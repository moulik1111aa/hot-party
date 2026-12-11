package app.hot.party;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.Base64;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The room hub that runs on the host phone. Plain Java (no Android classes), so it is unit-tested on a desktop JVM.
 *
 * - HTTP GET serves the web game (index.html and its files) to every browser on the hotspot.
 * - /ws upgrades to a WebSocket. The host's own WebView connects with ?host=TOKEN from this phone (loopback only);
 *   everyone else is a guest. The hub keeps no game state and stores nothing: it only relays.
 *
 * Hub to host:   "join:ID|ADDR"  "leave:ID"  "from:ID|PAYLOAD"
 * Host to hub:   "to:ID|PAYLOAD"  "all|PAYLOAD"  "allbut:ID|PAYLOAD"  "kick:ID"
 * Guest <-> hub: the payload as is (the game's own JSON).
 */
public final class HotHub {
    /** Where the web game's files come from (Android: the APK's assets; tests: a folder). */
    public interface Files {
        /** The file's bytes, or null if there is none. Path has no leading slash, e.g. "index.html". */
        byte[] read(String path) throws IOException;
    }

    public static final int MAX_GUESTS = 15;
    private static final int MAX_FRAME = 256 * 1024;
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    private final Files files;
    private final String hostToken;
    private final ExecutorService pool = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "hot-hub");
        t.setDaemon(true);
        return t;
    });
    private final Map<Integer, Conn> guests = new ConcurrentHashMap<>();
    private final AtomicInteger nextId = new AtomicInteger(1);
    private volatile Conn host;
    private volatile ServerSocket server;
    private volatile boolean running;

    public HotHub(Files files) {
        this.files = files;
        byte[] b = new byte[12];
        new SecureRandom().nextBytes(b);
        this.hostToken = Base64.getUrlEncoder().withoutPadding().encodeToString(b);
    }

    /** The secret the host's own page passes as ?host= so that no guest can claim the host seat. */
    public String hostToken() {
        return hostToken;
    }

    public int port() {
        ServerSocket s = server;
        return s == null ? -1 : s.getLocalPort();
    }

    public int guestCount() {
        return guests.size();
    }

    /** Starts listening on all interfaces; port 0 picks a free one. Returns the port. */
    public synchronized int start(int port) throws IOException {
        if (running) return port();
        ServerSocket s = new ServerSocket();
        s.setReuseAddress(true);
        s.bind(new InetSocketAddress(port), 32);
        server = s;
        running = true;
        pool.execute(() -> {
            while (running) {
                try {
                    Socket c = s.accept();
                    c.setTcpNoDelay(true);
                    pool.execute(() -> handle(c));
                } catch (IOException e) {
                    if (!running) break;
                }
            }
        });
        return s.getLocalPort();
    }

    public synchronized void stop() {
        running = false;
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
        }
        for (Conn c : guests.values()) c.close();
        guests.clear();
        if (host != null) host.close();
        host = null;
        pool.shutdownNow();
    }

    // ---- HTTP ----

    private void handle(Socket sock) {
        try {
            sock.setSoTimeout(15000);
            InputStream in = sock.getInputStream();
            OutputStream out = sock.getOutputStream();
            String head = readHead(in);
            if (head == null) {
                sock.close();
                return;
            }
            String[] lines = head.split("\r\n");
            String[] req = lines[0].split(" ");
            if (req.length < 2 || !req[0].equals("GET")) {
                respond(out, 405, "text/plain", "Only GET".getBytes(StandardCharsets.UTF_8));
                sock.close();
                return;
            }
            Map<String, String> h = new ConcurrentHashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int k = lines[i].indexOf(':');
                if (k > 0) h.put(lines[i].substring(0, k).trim().toLowerCase(Locale.ROOT), lines[i].substring(k + 1).trim());
            }
            String target = req[1];
            String path = target, query = "";
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q + 1);
            }
            if (path.equals("/ws") && "websocket".equalsIgnoreCase(h.getOrDefault("upgrade", ""))) {
                upgrade(sock, in, out, h, query);
                return;
            }
            serveFile(out, path);
            sock.close();
        } catch (IOException e) {
            try {
                sock.close();
            } catch (IOException ignored) {
            }
        }
    }

    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int state = 0;
        while (b.size() < 16384) {
            int c = in.read();
            if (c < 0) return null;
            b.write(c);
            state = (c == '\r' && (state == 0 || state == 2)) ? state + 1 : (c == '\n' && (state == 1 || state == 3)) ? state + 1 : 0;
            if (state == 4) return b.toString("ISO-8859-1");
        }
        return null;
    }

    private void serveFile(OutputStream out, String path) throws IOException {
        String p = path.equals("/") || path.isEmpty() ? "index.html" : path.substring(1);
        if (p.contains("..") || p.startsWith("/")) {
            respond(out, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8));
            return;
        }
        if (p.equals("hub.json")) {
            String json = "{\"app\":\"hot\",\"guests\":" + guests.size() + ",\"max\":" + MAX_GUESTS + ",\"host\":" + (host != null) + "}";
            respond(out, 200, "application/json", json.getBytes(StandardCharsets.UTF_8));
            return;
        }
        byte[] data = files.read(p);
        if (data == null && !p.contains(".")) data = files.read("index.html");
        if (data == null) {
            respond(out, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8));
            return;
        }
        respond(out, 200, mime(p), data);
    }

    static String mime(String p) {
        String e = p.substring(p.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (e) {
            case "html": return "text/html; charset=utf-8";
            case "js": return "text/javascript; charset=utf-8";
            case "css": return "text/css; charset=utf-8";
            case "json": return "application/json";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "svg": return "image/svg+xml";
            case "woff2": return "font/woff2";
            case "mp3": return "audio/mpeg";
            case "ogg": return "audio/ogg";
            case "wav": return "audio/wav";
            case "webmanifest": return "application/manifest+json";
            default: return "application/octet-stream";
        }
    }

    private static void respond(OutputStream out, int code, String type, byte[] body) throws IOException {
        String status = code == 200 ? "OK" : code == 404 ? "Not Found" : code == 403 ? "Forbidden" : "Error";
        String head = "HTTP/1.1 " + code + " " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length
                + "\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    // ---- WebSocket ----

    private void upgrade(Socket sock, InputStream in, OutputStream out, Map<String, String> h, String query) throws IOException {
        String key = h.get("sec-websocket-key");
        if (key == null) {
            respond(out, 403, "text/plain", "No key".getBytes(StandardCharsets.UTF_8));
            sock.close();
            return;
        }
        boolean wantsHost = query.contains("host=");
        boolean isHost = false;
        if (wantsHost) {
            InetAddress a = sock.getInetAddress();
            String tok = param(query, "host");
            isHost = a.isLoopbackAddress() && hostToken.equals(tok);
            if (!isHost) {
                respond(out, 403, "text/plain", "Not the host".getBytes(StandardCharsets.UTF_8));
                sock.close();
                return;
            }
        } else if (guests.size() >= MAX_GUESTS) {
            respond(out, 403, "text/plain", "Room is full".getBytes(StandardCharsets.UTF_8));
            sock.close();
            return;
        }
        String accept;
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-1");
            accept = Base64.getEncoder().encodeToString(sha.digest((key + WS_GUID).getBytes(StandardCharsets.ISO_8859_1)));
        } catch (Exception e) {
            throw new IOException(e);
        }
        out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                + accept + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
        sock.setSoTimeout(0);
        // A small send buffer for guests keeps a backlog in our own queue, where old snapshots can be dropped,
        // and not in the phone's network stack, where they would all be played back late.
        if (!isHost) {
            try {
                sock.setSendBufferSize(16 * 1024);
            } catch (SocketException ignored) {
            }
        }
        Conn c = new Conn(sock, in, out, isHost ? 0 : nextId.getAndIncrement());
        pool.execute(c::writeLoop);
        if (isHost) {
            Conn old = host;
            host = c;
            if (old != null) old.close();
            for (Conn g : guests.values()) c.send("join:" + g.id + "|" + g.addr);
        } else {
            guests.put(c.id, c);
            Conn hc = host;
            if (hc != null) hc.send("join:" + c.id + "|" + c.addr);
        }
        c.readLoop();
    }

    static String param(String query, String name) {
        for (String part : query.split("&")) {
            int e = part.indexOf('=');
            if (e > 0 && part.substring(0, e).equals(name)) return part.substring(e + 1);
        }
        return "";
    }

    private void onText(Conn from, String msg) {
        if (from.id != 0) {
            Conn hc = host;
            if (hc != null) hc.send("from:" + from.id + "|" + msg);
            return;
        }
        int bar = msg.indexOf('|');
        String cmd = bar < 0 ? msg : msg.substring(0, bar), payload = bar < 0 ? "" : msg.substring(bar + 1);
        if (cmd.equals("all")) {
            for (Conn g : guests.values()) g.send(payload);
        } else if (cmd.startsWith("to:")) {
            Conn g = guests.get(parseId(cmd.substring(3)));
            if (g != null) g.send(payload);
        } else if (cmd.startsWith("allbut:")) {
            int skip = parseId(cmd.substring(7));
            for (Conn g : guests.values()) if (g.id != skip) g.send(payload);
        } else if (cmd.startsWith("kick:")) {
            Conn g = guests.get(parseId(cmd.substring(5)));
            if (g != null) g.close();
        }
    }

    private static int parseId(String s) {
        try {
            return Integer.parseInt(s.trim());
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private void onClose(Conn c) {
        if (c.id == 0) {
            if (host == c) host = null;
            return;
        }
        if (guests.remove(c.id) != null) {
            Conn hc = host;
            if (hc != null) hc.send("leave:" + c.id);
        }
    }

    private static final String SNAP = "{\"t\":\"snap\"", START = "{\"t\":\"start\"", END = "{\"t\":\"end\"";

    private static final class Out {
        final String text;
        final boolean snap, barrier;

        Out(String text, boolean snap, boolean barrier) {
            this.text = text;
            this.snap = snap;
            this.barrier = barrier;
        }
    }

    private final class Conn {
        final Socket sock;
        final InputStream in;
        final OutputStream out;
        final int id;
        final String addr;
        private volatile boolean open = true;

        Conn(Socket sock, InputStream in, OutputStream out, int id) {
            this.sock = sock;
            this.in = in;
            this.out = out;
            this.id = id;
            this.addr = sock.getInetAddress().getHostAddress();
        }

        void readLoop() {
            ByteArrayOutputStream msg = new ByteArrayOutputStream();
            try {
                while (open) {
                    int b0 = in.read(), b1 = in.read();
                    if (b0 < 0 || b1 < 0) break;
                    boolean fin = (b0 & 0x80) != 0;
                    int op = b0 & 0x0F;
                    boolean masked = (b1 & 0x80) != 0;
                    long len = b1 & 0x7F;
                    if (len == 126) len = (readN(2));
                    else if (len == 127) len = readN(8);
                    if (len > MAX_FRAME || msg.size() + len > MAX_FRAME) break;
                    byte[] mask = new byte[4];
                    if (masked) readFully(mask);
                    byte[] data = new byte[(int) len];
                    readFully(data);
                    if (masked) for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
                    if (op == 8) break;
                    if (op == 9) {
                        frame(10, data);
                        continue;
                    }
                    if (op == 10) continue;
                    if (op == 1 || op == 0 || op == 2) {
                        msg.write(data);
                        if (fin) {
                            if (op != 2 || msg.size() > 0) onText(this, msg.toString("UTF-8"));
                            msg.reset();
                        }
                    }
                }
            } catch (IOException ignored) {
            }
            shut(false); // the other end is gone or said goodbye; never wait on a link that may not drain
        }

        private long readN(int n) throws IOException {
            long v = 0;
            for (int i = 0; i < n; i++) {
                int b = in.read();
                if (b < 0) throw new IOException("eof");
                v = (v << 8) | b;
            }
            return v;
        }

        private void readFully(byte[] b) throws IOException {
            int off = 0;
            while (off < b.length) {
                int n = in.read(b, off, b.length - off);
                if (n < 0) throw new IOException("eof");
                off += n;
            }
        }

        /*
         * Outgoing messages wait in this connection's own queue and one writer thread sends them, so a phone with a weak
         * link never holds up the host or the other guests. Game snapshots are whole states: a newer one replaces any
         * older one still waiting (never across a game's start or end), so a guest that falls behind catches up at once
         * instead of replaying old frames.
         */
        private final ArrayDeque<Out> queue = new ArrayDeque<>();
        private static final int MAX_QUEUE = 3000;

        void send(String text) {
            if (!open) return;
            boolean snap = text.startsWith(SNAP), barrier = text.startsWith(START) || text.startsWith(END);
            synchronized (queue) {
                if (snap) {
                    for (Iterator<Out> it = queue.descendingIterator(); it.hasNext(); ) {
                        Out o = it.next();
                        if (o.barrier) break;
                        if (o.snap) it.remove();
                    }
                }
                queue.addLast(new Out(text, snap, barrier));
                queue.notifyAll();
                if (queue.size() <= MAX_QUEUE) return;
                queue.clear();
            }
            // Far behind and not reading: drop the link without waiting on it. The page reconnects and gets the room afresh.
            shut(false);
        }

        void writeLoop() {
            ByteArrayOutputStream batch = new ByteArrayOutputStream(8192);
            try {
                while (true) {
                    synchronized (queue) {
                        while (open && queue.isEmpty()) queue.wait(1000);
                        if (!open) break;
                        // Everything waiting goes out in one write.
                        Out o;
                        while (batch.size() < 64 * 1024 && (o = queue.pollFirst()) != null) frameTo(batch, 1, o.text.getBytes(StandardCharsets.UTF_8));
                    }
                    synchronized (out) {
                        out.write(batch.toByteArray());
                        out.flush();
                    }
                    batch.reset();
                }
            } catch (IOException | InterruptedException e) {
                closeQuietly();
            }
        }

        private void frame(int op, byte[] data) throws IOException {
            ByteArrayOutputStream f = new ByteArrayOutputStream(data.length + 10);
            frameTo(f, op, data);
            synchronized (out) {
                out.write(f.toByteArray());
                out.flush();
            }
        }

        private void frameTo(ByteArrayOutputStream f, int op, byte[] data) {
            f.write(0x80 | op);
            if (data.length < 126) f.write(data.length);
            else if (data.length < 65536) {
                f.write(126);
                f.write(data.length >> 8);
                f.write(data.length & 255);
            } else {
                f.write(127);
                for (int i = 7; i >= 0; i--) f.write((int) (((long) data.length >> (8 * i)) & 255));
            }
            f.write(data, 0, data.length);
        }

        private void closeQuietly() {
            try {
                shut(false);
            } catch (RuntimeException ignored) {
            }
        }

        /** Closes the link at once. No goodbye frame: a link that is not draining would make the caller wait on it. */
        void close() {
            shut(false);
        }

        private void shut(boolean polite) {
            synchronized (this) {
                if (!open) return;
                open = false;
            }
            synchronized (queue) {
                queue.clear();
                queue.notifyAll();
            }
            if (polite) {
                try {
                    frame(8, new byte[0]);
                } catch (IOException | RuntimeException ignored) {
                }
            }
            try {
                sock.close();
            } catch (IOException ignored) {
            }
            onClose(this);
        }
    }

    /** Desktop test entry: java HotHub.java <webDir> <port>; prints the host token. */
    public static void main(String[] args) throws Exception {
        java.io.File dir = new java.io.File(args.length > 0 ? args[0] : ".");
        HotHub hub = new HotHub(p -> {
            java.io.File f = new java.io.File(dir, p);
            return f.isFile() ? java.nio.file.Files.readAllBytes(f.toPath()) : null;
        });
        int port = hub.start(args.length > 1 ? Integer.parseInt(args[1]) : 0);
        System.out.println("{\"port\":" + port + ",\"token\":\"" + hub.hostToken() + "\"}");
        System.out.flush();
        Thread.sleep(Long.MAX_VALUE);
    }
}
