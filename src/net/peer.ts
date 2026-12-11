// iPhone hosting (beta): WebRTC data channels between phones on the host's Personal Hotspot, set up by
// swapping two QR codes per guest. No server is involved: the codes carry the few connection details,
// and each phone rebuilds a standard session description from them.
//
// A code looks like: H1|<ufrag>|<pwd>|<fingerprint, base64>|<ip:port,ip:port>   (offer from the host)
//                    G1|...                                                         (answer from a guest)

import type { ClientSide, ClientTransport, HostSide, HostTransport } from './transport.ts';

const b64 = {
  fromHex: (hex: string) => btoa(String.fromCharCode(...hex.split(':').map((x) => parseInt(x, 16)))),
  toHex: (s: string) =>
    [...atob(s)]
      .map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
      .join(':'),
};

interface Parts { ufrag: string; pwd: string; fp: string; cands: string[] }

function pack(kind: 'H' | 'G', sdp: string): string {
  const get = (re: RegExp) => sdp.match(re)?.[1] ?? '';
  const ufrag = get(/a=ice-ufrag:(\S+)/), pwd = get(/a=ice-pwd:(\S+)/), fp = get(/a=fingerprint:sha-256 (\S+)/);
  const cands: string[] = [];
  for (const m of sdp.matchAll(/a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (host|srflx)/gi)) {
    const ip = m[1];
    // mDNS names (abc.local) cannot be reached by the other phone; Safari shows real addresses once the camera is allowed.
    if (ip.endsWith('.local') || ip.includes(':')) continue;
    const c = `${ip}:${m[2]}`;
    if (!cands.includes(c)) cands.push(c);
  }
  if (!ufrag || !pwd || !fp) throw new Error('Could not read the connection details');
  return [`${kind}1`, ufrag, pwd, b64.fromHex(fp), cands.slice(0, 4).join(',')].join('|');
}

function unpack(code: string, want: 'H' | 'G'): Parts {
  const [k, ufrag, pwd, fp, cands] = code.trim().split('|');
  if (k !== `${want}1` || !ufrag || !pwd || !fp) throw new Error(want === 'H' ? "That is not a host's code" : "That is not a player's code");
  return { ufrag, pwd, fp: b64.toHex(fp), cands: (cands ?? '').split(',').filter(Boolean) };
}

function sdpFrom(p: Parts, setup: 'actpass' | 'active'): string {
  const lines = [
    'v=0',
    `o=- ${Math.floor(Math.random() * 1e15)} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    ...p.cands.map((c, i) => {
      const [ip, port] = c.split(':');
      return `a=candidate:${i + 1} 1 udp ${2122260223 - i} ${ip} ${port} typ host generation 0`;
    }),
    `a=ice-ufrag:${p.ufrag}`,
    `a=ice-pwd:${p.pwd}`,
    'a=ice-options:trickle',
    `a=fingerprint:sha-256 ${p.fp}`,
    `a=setup:${setup}`,
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
  ];
  if (p.cands.length) lines.push('a=end-of-candidates');
  return lines.join('\r\n') + '\r\n';
}

/** Wait until the phone has found its addresses (or give up after a moment and use what it has). */
function gathered(pc: RTCPeerConnection, ms = 2500): Promise<void> {
  return new Promise((done) => {
    if (pc.iceGatheringState === 'complete') return done();
    const t = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(t);
        done();
      }
    });
  });
}

const CONFIG: RTCConfiguration = { iceServers: [] }; // same Wi-Fi only: no outside servers

/** The host phone: one data channel per guest. */
export class PeerHost implements HostTransport {
  private side: HostSide | null = null;
  private next = 1;
  private links = new Map<number, { pc: RTCPeerConnection; dc: RTCDataChannel; open: boolean }>();

  start(side: HostSide): void {
    this.side = side;
  }

  /** Makes a new invitation. Show code as a QR; then accept() the guest's answer. */
  async invite(): Promise<{ id: number; code: string }> {
    const id = this.next++;
    const pc = new RTCPeerConnection(CONFIG);
    const dc = pc.createDataChannel('hot', { ordered: true });
    const link = { pc, dc, open: false };
    this.links.set(id, link);
    dc.onopen = () => {
      link.open = true;
      this.side?.onJoin(id);
    };
    dc.onmessage = (e) => this.side?.onMessage(id, String(e.data));
    const gone = () => {
      if (!this.links.has(id)) return;
      const was = link.open;
      this.links.delete(id);
      if (was) this.side?.onLeave(id);
    };
    dc.onclose = gone;
    pc.onconnectionstatechange = () => (pc.connectionState === 'failed' || pc.connectionState === 'closed') && gone();
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    return { id, code: pack('H', pc.localDescription!.sdp) };
  }

  async accept(id: number, code: string): Promise<void> {
    const link = this.links.get(id);
    if (!link) throw new Error('That invitation has expired');
    await link.pc.setRemoteDescription({ type: 'answer', sdp: sdpFrom(unpack(code, 'G'), 'active') });
  }

  /** Whether a guest on this invitation has connected. */
  opened(id: number): boolean {
    return !!this.links.get(id)?.open;
  }

  /** Forget an invitation nobody answered. */
  drop(id: number): void {
    const l = this.links.get(id);
    if (l && !l.open) {
      l.pc.close();
      this.links.delete(id);
    }
  }

  send(id: number, raw: string): void {
    const l = this.links.get(id);
    if (l?.open && l.dc.readyState === 'open') l.dc.send(raw);
  }
  broadcast(raw: string, except?: number): void {
    for (const [id] of this.links) if (id !== except) this.send(id, raw);
  }
  kick(id: number): void {
    const l = this.links.get(id);
    l?.pc.close();
  }
  close(): void {
    for (const l of this.links.values()) l.pc.close();
    this.links.clear();
  }
}

/** A guest phone joining an iPhone host: read the host's code, answer with a code of our own. */
export class PeerGuest implements ClientTransport {
  private pc = new RTCPeerConnection(CONFIG);
  private dc: RTCDataChannel | null = null;
  private side: ClientSide | null = null;
  private used = false;

  /** Reads the host's code and returns ours to show back. */
  async answer(hostCode: string): Promise<string> {
    const pc = this.pc;
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      this.dc = dc;
      dc.onopen = () => this.side?.onOpen();
      dc.onmessage = (m) => this.side?.onMessage(String(m.data));
      dc.onclose = () => this.side?.onClose();
      if (dc.readyState === 'open') this.side?.onOpen();
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: sdpFrom(unpack(hostCode, 'H'), 'actpass') });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    return pack('G', pc.localDescription!.sdp);
  }

  connect(side: ClientSide): void {
    // A data channel cannot be reopened without new codes: a second connect only reports the loss.
    if (this.used) return void setTimeout(() => side.onClose(), 50);
    this.used = true;
    this.side = side;
    if (this.dc?.readyState === 'open') side.onOpen();
  }
  send(raw: string): void {
    if (this.dc?.readyState === 'open') this.dc.send(raw);
  }
  close(): void {
    this.pc.close();
  }
}

export const peerCodes = { pack, unpack, sdpFrom };
