package app.hot.party;

import android.Manifest;
import android.content.Context;
import android.content.res.AssetManager;
import android.net.wifi.SoftApConfiguration;
import android.net.wifi.WifiConfiguration;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;

/**
 * Starts a room on this phone: a local-only hotspot (no internet is shared, Android picks the name and
 * password) and the room hub that serves the game page and relays messages. Nothing is stored.
 */
@CapacitorPlugin(
    name = "Hot",
    permissions = {
        @Permission(alias = "nearby", strings = { "android.permission.NEARBY_WIFI_DEVICES" }),
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION })
    }
)
public class HotPlugin extends Plugin {
    private static final int PORT = 8080;
    private HotHub hub;
    private WifiManager.LocalOnlyHotspotReservation reservation;
    private String ssid, pass;

    @PluginMethod
    public void startRoom(PluginCall call) {
        String alias = Build.VERSION.SDK_INT >= 33 ? "nearby" : "location";
        if (getPermissionState(alias) != PermissionState.GRANTED) {
            requestPermissionForAlias(alias, call, "permsDone");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void permsDone(PluginCall call) {
        begin(call);
    }

    private void begin(PluginCall call) {
        try {
            startHub();
        } catch (IOException e) {
            call.reject("The room could not start: " + e.getMessage());
            return;
        }
        boolean wantHotspot = call.getBoolean("hotspot", true);
        String alias = Build.VERSION.SDK_INT >= 33 ? "nearby" : "location";
        if (!wantHotspot || getPermissionState(alias) != PermissionState.GRANTED) {
            call.resolve(result(false, wantHotspot ? "permission" : "off"));
            return;
        }
        if (reservation != null) {
            call.resolve(result(true, null));
            return;
        }
        WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        try {
            wifi.startLocalOnlyHotspot(new WifiManager.LocalOnlyHotspotCallback() {
                @Override
                public void onStarted(WifiManager.LocalOnlyHotspotReservation r) {
                    reservation = r;
                    readConfig(r);
                    // The hotspot's address appears a moment after it starts.
                    new Handler(Looper.getMainLooper()).postDelayed(() -> call.resolve(result(true, null)), 700);
                }

                @Override
                public void onStopped() {
                    reservation = null;
                    notifyListeners("hotspot", new JSObject().put("on", false));
                }

                @Override
                public void onFailed(int reason) {
                    String why = reason == ERROR_INCOMPATIBLE_MODE ? "incompatible" : reason == ERROR_TETHERING_DISALLOWED ? "disallowed" : reason == ERROR_NO_CHANNEL ? "nochannel" : "generic";
                    call.resolve(result(false, why));
                }
            }, new Handler(Looper.getMainLooper()));
        } catch (Exception e) {
            call.resolve(result(false, "error: " + e.getMessage()));
        }
    }

    @SuppressWarnings("deprecation")
    private void readConfig(WifiManager.LocalOnlyHotspotReservation r) {
        ssid = null;
        pass = null;
        if (Build.VERSION.SDK_INT >= 30) {
            SoftApConfiguration c = r.getSoftApConfiguration();
            if (c != null) {
                ssid = Build.VERSION.SDK_INT >= 33 && c.getWifiSsid() != null ? c.getWifiSsid().toString() : c.getSsid();
                pass = c.getPassphrase();
            }
        } else {
            WifiConfiguration c = r.getWifiConfiguration();
            if (c != null) {
                ssid = c.SSID;
                pass = c.preSharedKey;
            }
        }
        if (ssid != null && ssid.length() > 1 && ssid.startsWith("\"") && ssid.endsWith("\"")) ssid = ssid.substring(1, ssid.length() - 1);
    }

    private JSObject result(boolean hotspot, String why) {
        JSObject o = new JSObject();
        o.put("hotspot", hotspot);
        if (why != null) o.put("why", why);
        if (hotspot) {
            o.put("ssid", ssid);
            o.put("pass", pass);
        }
        o.put("ip", address(hotspot));
        o.put("port", hub.port());
        o.put("token", hub.hostToken());
        return o;
    }

    @PluginMethod
    public void stopRoom(PluginCall call) {
        stopAll();
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject o = new JSObject();
        o.put("room", hub != null);
        o.put("hotspot", reservation != null);
        o.put("guests", hub != null ? hub.guestCount() : 0);
        if (hub != null) o.put("ip", address(reservation != null));
        call.resolve(o);
    }

    /** Keeps the screen awake while a room is open, so the phone does not sleep mid-game. */
    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = call.getBoolean("on", true);
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    private void startHub() throws IOException {
        if (hub != null) return;
        AssetManager assets = getContext().getAssets();
        HotHub h = new HotHub(path -> {
            try (InputStream in = assets.open("public/" + path)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                return out.toByteArray();
            } catch (IOException e) {
                return null;
            }
        });
        try {
            h.start(PORT);
        } catch (IOException e) {
            h.start(0); // 8080 is taken: any free port
        }
        hub = h;
    }

    private void stopAll() {
        if (reservation != null) {
            try {
                reservation.close();
            } catch (Exception ignored) {
            }
            reservation = null;
        }
        if (hub != null) {
            hub.stop();
            hub = null;
        }
    }

    /** This phone's address that other phones can reach: the hotspot's when it is on, else the Wi-Fi's. */
    private static String address(boolean hotspot) {
        String best = null;
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                String name = ni.getName();
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address)) continue;
                    String ip = a.getHostAddress();
                    boolean ap = name.startsWith("ap") || name.startsWith("swlan") || name.startsWith("softap") || name.contains("wlan1");
                    if (hotspot && ap) return ip;
                    if (!hotspot && name.startsWith("wlan")) return ip;
                    if (best == null && (ip.startsWith("192.168.") || ip.startsWith("10.") || ip.startsWith("172."))) best = ip;
                }
            }
        } catch (Exception ignored) {
        }
        return best;
    }

    @Override
    protected void handleOnDestroy() {
        stopAll();
    }
}
