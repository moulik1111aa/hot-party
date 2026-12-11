// How messages travel. The room's logic never knows which of these it is running on.
//
// - Hub (Android host): the host's page talks to the Java hub on this phone; guests reach the same hub over the hotspot.
// - Local: everything in one page (tests, and the host's own player on any transport).
// - Peer (iPhone host, beta): WebRTC data channels, set up by swapping QR codes. See peer.ts.

export interface HostSide {
  /** A player's screen connected (id is the transport's own id). */
  onJoin: (id: number) => void;
  onLeave: (id: number) => void;
  onMessage: (id: number, raw: string) => void;
}

export interface HostTransport {
  start(side: HostSide): void;
  send(id: number, raw: string): void;
  broadcast(raw: string, except?: number): void;
  kick(id: number): void;
  close(): void;
  /** True while outgoing messages are piling up faster than they leave: the room then skips game snapshots. */
  busy?(): boolean;
}

export interface ClientSide {
  onOpen: () => void;
  onMessage: (raw: string) => void;
  onClose: () => void;
}

export interface ClientTransport {
  connect(side: ClientSide): void;
  send(raw: string): void;
  close(): void;
}

/** The host's page, connected to the Java hub on the same phone. */
export class HubHostTransport implements HostTransport {
  private ws: WebSocket | null = null;
  private side: HostSide | null = null;
  private closed = false;
  private known = new Set<number>();
  constructor(private url: string) {}

  start(side: HostSide): void {
    this.side = side;
    this.open();
  }

  private open(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onmessage = (e) => {
      const m = String(e.data), bar = m.indexOf('|');
      const head = bar < 0 ? m : m.slice(0, bar), rest = bar < 0 ? '' : m.slice(bar + 1);
      if (head.startsWith('join:')) {
        const id = Number(head.slice(5));
        if (!this.known.has(id)) {
          this.known.add(id);
          this.side?.onJoin(id);
        }
      } else if (head.startsWith('leave:')) {
        const id = Number(head.slice(6));
        if (this.known.delete(id)) this.side?.onLeave(id);
      } else if (head.startsWith('from:')) this.side?.onMessage(Number(head.slice(5)), rest);
    };
    // The page can be paused by the phone; reconnect to the hub, which kept every guest connected.
    ws.onclose = () => {
      if (!this.closed) setTimeout(() => this.open(), 400);
    };
  }

  send(id: number, raw: string): void {
    this.ws?.readyState === 1 && this.ws.send(`to:${id}|${raw}`);
  }
  broadcast(raw: string, except?: number): void {
    if (this.ws?.readyState !== 1) return;
    this.ws.send(except === undefined ? `all|${raw}` : `allbut:${except}|${raw}`);
  }
  kick(id: number): void {
    this.ws?.readyState === 1 && this.ws.send(`kick:${id}`);
  }
  busy(): boolean {
    return (this.ws?.bufferedAmount ?? 0) > 96 * 1024;
  }
  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}

/** A guest's page (browser or app) connected to the hub over the hotspot. */
export class HubClientTransport implements ClientTransport {
  private ws: WebSocket | null = null;
  constructor(private url: string) {}
  connect(side: ClientSide): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => side.onOpen();
    ws.onmessage = (e) => side.onMessage(String(e.data));
    ws.onclose = () => side.onClose();
  }
  send(raw: string): void {
    this.ws?.readyState === 1 && this.ws.send(raw);
  }
  close(): void {
    this.ws?.close();
  }
}

/** Host and players in one page: tests, and the host's own player. Delivery is async, like a network. */
export class LocalHub {
  private side: HostSide | null = null;
  private clients = new Map<number, ClientSide>();
  private next = 1000;
  /** Extra delay in ms per message (tests can simulate lag). */
  lag = 0;
  private later(f: () => void) {
    this.lag ? setTimeout(f, this.lag) : queueMicrotask(f);
  }

  host(): HostTransport {
    return {
      start: (side) => {
        this.side = side;
        for (const id of this.clients.keys()) side.onJoin(id);
      },
      send: (id, raw) => this.later(() => this.clients.get(id)?.onMessage(raw)),
      broadcast: (raw, except) => {
        for (const [id, c] of this.clients) if (id !== except) this.later(() => c.onMessage(raw));
      },
      kick: (id) => {
        const c = this.clients.get(id);
        this.clients.delete(id);
        if (c) this.later(() => c.onClose());
        this.later(() => this.side?.onLeave(id));
      },
      close: () => {
        for (const c of this.clients.values()) this.later(() => c.onClose());
        this.clients.clear();
      },
    };
  }

  client(): ClientTransport {
    const id = this.next++;
    let side: ClientSide | null = null;
    return {
      connect: (s) => {
        side = s;
        this.clients.set(id, s);
        this.later(() => {
          s.onOpen();
          this.side?.onJoin(id);
        });
      },
      send: (raw) => this.later(() => this.clients.has(id) && this.side?.onMessage(id, raw)),
      close: () => {
        if (!this.clients.delete(id)) return;
        this.later(() => {
          side?.onClose();
          this.side?.onLeave(id);
        });
      },
    };
  }
}
