const CROWN = '<svg viewBox="0 0 27 19" width="25" height="18"><path d="M4.5 17 L3.5 6 L9.5 11 L14.5 4 L19.5 11 L25.5 6 L24.5 17 Z" fill="#FF4FA3" style="mix-blend-mode:multiply"/><path d="M2 14 L1 3 L7 8 L12 1 L17 8 L23 3 L22 14 Z" fill="#FFD400" stroke="#1C1A33" stroke-width="1.6" stroke-linejoin="round"/></svg>';
// The app around the games: name, create or join a room, the lobby, each game's intro, the game itself,
// results and the podium. The same page runs on the host's Android app and in every guest's browser.
// Nothing is saved: the name and a reconnect code live in this tab's session only.

import { GAMES, GAME_LIST } from '../games/index.ts';
import type { GameDef, ViewCtx } from '../games/api.ts';
import { COLORS, type LobbyState, type PlayerInfo } from '../net/protocol.ts';
import { RoomClient } from '../net/client.ts';
import { Room } from '../net/room.ts';
import { HubClientTransport, HubHostTransport, LocalHub, type ClientTransport } from '../net/transport.ts';
import { Fx } from '../render/fx.ts';
import { SHAPES, chap, cut, flat, ink, isDark, printInk } from '../render/theme.ts';
import { Sound } from '../ui/sound.ts';
import { Backdrop, wipe } from '../ui/bg.ts';
import { qrSvg, wifiCode } from '../ui/qr.ts';
import { ICON, avatar, h, sheet, toast } from './dom.ts';
import { Hot, canHost, type RoomInfo } from './native.ts';
import { Stage } from './stage.ts';
import { addBots } from './demo.ts';
import { PeerGuest, PeerHost } from '../net/peer.ts';
import { allowCamera, scan, type Scanner } from '../ui/scan.ts';

export type Mode = 'native' | 'guest' | 'web';

interface Started { game: string; seed: number; at: number; players: number[]; round: number }

const WORDS = ['CHILI', 'EMBER', 'BLAZE', 'SPARK', 'SALSA', 'CURRY', 'LAVA', 'FLARE', 'MANGO', 'SUNNY', 'TOAST', 'COMET'];
const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get: (k: string) => {
    try {
      return sessionStorage.getItem(`hot.${k}`) ?? '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      sessionStorage.setItem(`hot.${k}`, v);
    } catch {
      /* private mode: fine, nothing is kept */
    }
  },
};

export class App {
  private ui = document.getElementById('ui')!;
  private gameCanvas = document.getElementById('game') as HTMLCanvasElement;
  private back: Backdrop;
  private sound = new Sound();
  private current: HTMLElement | null = null;
  private screenKind = '';
  private name = store.get('name');
  private client: RoomClient | null = null;
  private room: Room | null = null;
  private info: RoomInfo | null = null;
  private st: LobbyState | null = null;
  private started: Started | null = null;
  private stage: Stage | null = null;
  private ending: { ranks: { id: number; place: number; points: number }[]; line: string } | null = null;
  private corner: HTMLElement | null = null;
  private lobbyView: { update(st: LobbyState): void } | null = null;
  private introTimer: ReturnType<typeof setInterval> | null = null;
  private lastSnap = 0;
  private syncChip: HTMLElement | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private joinOpen = true;
  private peer: PeerHost | null = null;
  private stopBots: (() => void) | null = null;
  private joinTouched = false;

  constructor(private mode: Mode) {
    this.back = new Backdrop(document.getElementById('bg') as HTMLCanvasElement);
    this.back.fx.reduced = reduced;
    // Sound can only start after a tap.
    addEventListener('pointerdown', () => this.sound.unlock(), { capture: true });
    this.guardBack();
    if (mode === 'native') this.home();
    else if (mode === 'guest') {
      // A reload in the middle of a party goes straight back in, with the same seat.
      if (this.name && store.get('resume')) this.join();
      else this.home();
    } else this.landing();
  }

  // ---------------------------------------------------------------- screens

  private show(el: HTMLElement, kind: string): void {
    const old = this.current;
    if (old) {
      old.classList.add('out');
      setTimeout(() => old.remove(), 300);
    }
    el.classList.add('screen');
    this.ui.append(el);
    this.current = el;
    this.screenKind = kind;
    // one theme per screen: Print for the game intro and results, Shapes for everything else
    this.back.look = kind === 'intro' || kind === 'results' ? 'print' : 'shapes';
    if (this.back.look === 'print') el.classList.add('print');
    if (kind !== 'lobby') this.lobbyView = null;
    if (kind === 'intro' || kind === 'results') document.querySelector('.toast')?.remove(); // the intro shows the rules itself
    if (kind !== 'intro' && this.introTimer) {
      clearInterval(this.introTimer);
      this.introTimer = null;
    }
  }

  private hero(): HTMLElement {
    const cv = h('canvas', { style: { width: '120px', height: '120px', margin: '0 auto 6px', display: 'block' } });
    const d = Math.min(2, devicePixelRatio || 1);
    cv.width = cv.height = 120 * d;
    const c = cv.getContext('2d')!;
    const draw = (t: number) => {
      if (!cv.isConnected && t > 1000) return;
      c.setTransform(d, 0, 0, d, 0, 0);
      c.clearRect(0, 0, 120, 120);
      chap(c, 56, 58, 40, SHAPES.tomato, t / 1000, { line: 5, shadow: 7, look: Math.sin(t / 900) * 0.8, squash: Math.sin(t / 260) * 0.03 });
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    return h('div', {}, cv, h('div', { class: 'logo' }, 'Hot'));
  }

  private nameField(onGo: () => void): HTMLInputElement {
    const f = h('input', { class: 'field', placeholder: 'Your name', maxlength: '14', autocomplete: 'off', autocapitalize: 'words', enterkeyhint: 'go', spellcheck: 'false' }) as HTMLInputElement;
    f.value = this.name;
    f.addEventListener('keydown', (e) => e.key === 'Enter' && onGo());
    return f;
  }

  private takeName(f: HTMLInputElement): boolean {
    const n = f.value.trim().slice(0, 14);
    if (!n) {
      f.focus();
      f.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-10px)' }, { transform: 'translateX(10px)' }, { transform: 'translateX(0)' }], { duration: 260 });
      return false;
    }
    this.name = n;
    store.set('name', n);
    return true;
  }

  /** First screen in the app or after scanning the host's code: your name and one big button. */
  private home(): void {
    this.back.accent = '#FF4D6D';
    this.back.hotties = true;
    const native = this.mode === 'native';
    let f: HTMLInputElement;
    const go = () => {
      if (!this.takeName(f)) return;
      this.sound.unlock();
      this.sound.pop();
      if (native) void this.createRoom();
      else this.join();
    };
    f = this.nameField(go);
    this.show(
      h(
        'div',
        { class: 'center stagger' },
        this.hero(),
        h('p', { class: 'tag' }, native ? 'Party games for phones in one room' : 'You found the party'),
        h('div', { style: { height: '34px' } }),
        f,
        h('div', { style: { height: '14px' } }),
        h('button', { class: 'btn', style: { minWidth: '240px' }, onclick: go }, native ? 'Create room' : 'Join the room'),
        h('div', { style: { height: '22px' } }),
        h('p', { class: 'small', style: { maxWidth: '300px' } }, native ? 'Joining a friend instead? Point your camera at the code on their phone.' : 'No sign-up. Your name only lasts for this party.'),
      ),
      'home',
    );
  }

  /** A page opened outside a room (no hub behind it): join an iPhone host, host from this phone, or try with bots. */
  private landing(): void {
    this.back.accent = '#FF4D6D';
    this.back.hotties = true;
    let f: HTMLInputElement;
    const need = (run: () => void) => () => {
      if (!this.takeName(f)) return;
      this.sound.unlock();
      this.sound.pop();
      run();
    };
    f = this.nameField(need(() => this.joinWithCode()));
    const wide = { minWidth: '260px' };
    this.show(
      h(
        'div',
        { class: 'center stagger' },
        this.hero(),
        h('p', { class: 'tag' }, 'Party games for phones in one room'),
        h('div', { style: { height: '26px' } }),
        f,
        h('div', { style: { height: '14px' } }),
        h('div', { class: 'col', style: { alignItems: 'center' } },
          h('button', { class: 'btn', style: wide, onclick: need(() => this.joinWithCode()) }, 'Join with a code'),
          h('button', { class: 'btn ghost', style: wide, onclick: need(() => this.hostFromPhone()) }, 'Host from this phone', h('span', { class: 'beta' }, 'BETA')),
          h('button', { class: 'btn ghost', style: wide, onclick: need(() => this.tryBots()) }, 'Try it with bots'),
        ),
        h('div', { style: { height: '18px' } }),
        h('p', { class: 'small', style: { maxWidth: '320px' } },
          location.hash === '#join'
            ? "On the host's phone they tap Add a player. Tap Join with a code and point your camera at it."
            : "Joining an Android host? Scan the codes on their phone with your camera app instead."),
      ),
      'landing',
    );
  }

  /** Play against three bots on this screen: no network, nothing to set up. */
  private tryBots(): void {
    const room = new Room({ name: 'BOTS', games: GAMES });
    this.room = room;
    const local = new LocalHub();
    room.attach(local.host());
    room.run(60);
    this.connect(() => local.client(), () => {
      this.stopBots = addBots(local, 3);
    });
  }

  // ---------------------------------------------------------------- iPhone hosting (beta): codes swapped by camera

  private pageUrl(): string {
    return `${location.origin}${location.pathname}#join`;
  }

  private hostFromPhone(): void {
    if (typeof RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia)
      return this.problem('This browser cannot host', 'Hosting from a phone needs camera access and WebRTC, which Safari on iPhone and Chrome on Android have. This page must also be opened over https.', { label: 'Back', run: () => this.landing() });
    const step = (n: string, ...kids: (Node | string)[]) => h('div', { class: 'panel', style: { textAlign: 'left' } }, h('p', { class: 'sub' }, h('span', { class: 'num' }, n), ...kids));
    const go = async () => {
      btn.disabled = true;
      const ok = await allowCamera();
      btn.disabled = false;
      if (!ok) return toast("Hot needs the camera to scan each player's code. Allow it for this page and try again.", 5000);
      this.startPeerRoom();
    };
    const btn = h('button', { class: 'btn go wide', onclick: () => void go() }, 'Allow camera and open the room');
    this.show(
      h(
        'div',
        { class: 'stagger' },
        h('h2', {}, 'Host from this phone', h('span', { class: 'beta' }, 'BETA')),
        h('p', { class: 'sub', style: { margin: '6px 0 14px' } }, 'Three steps, then you pick games as usual.'),
        step('1', 'Turn on your hotspot. On iPhone: Settings, Personal Hotspot, Allow Others to Join.'),
        step('2', 'Friends join your hotspot, then open Hot from the code you show them in the room.'),
        step('3', 'For each friend, tap Add a player. They scan your code, then you scan theirs.'),
        h('div', { class: 'note', style: { marginTop: '12px' } }, 'Keep this screen on and Hot open while you play. In this beta the room can drop if your screen locks.'),
        h('div', { class: 'spacer' }),
        h('div', { class: 'col' }, btn, h('button', { class: 'btn ghost wide', onclick: () => this.landing() }, 'Back')),
      ),
      'peer-setup',
    );
  }

  private startPeerRoom(): void {
    const room = new Room({ name: WORDS[Math.floor(Math.random() * WORDS.length)], games: GAMES });
    this.room = room;
    const local = new LocalHub();
    room.attach(local.host());
    room.run(60);
    const peer = new PeerHost();
    this.peer = peer;
    this.connect(() => local.client(), () => room.attach(peer));
  }

  private peerPanel(): HTMLElement {
    return h(
      'div',
      { class: 'panel join' },
      h('h3', {}, 'Add players'),
      h('div', { class: 'step' }, h('div', { class: 'qr', html: qrSvg(this.pageUrl()) }), h('p', { class: 'sub' }, 'Friends on your hotspot scan this with their camera to open Hot, then tap Join with a code.')),
      h('button', { class: 'btn go wide', onclick: () => void this.invite() }, 'Add a player'),
    );
  }

  private async invite(): Promise<void> {
    const peer = this.peer;
    if (!peer) return;
    const ov = h('div', { class: 'overlay' }, h('div', { class: 'spin' }), h('p', { class: 'sub' }, 'Making a code…'));
    document.body.append(ov);
    let inv: { id: number; code: string };
    try {
      inv = await peer.invite();
    } catch (e) {
      ov.remove();
      return toast(`Could not make a code: ${(e as Error).message}`, 5000);
    }
    let sc: Scanner | null = null;
    const cancel = () => {
      sc?.stop();
      peer.drop(inv.id);
      ov.remove();
    };
    const showCode = () =>
      ov.replaceChildren(
        h('h2', {}, 'Add a player'),
        h('p', { class: 'sub' }, h('span', { class: 'num' }, '1'), 'Your friend taps Join with a code and scans this'),
        h('div', { class: 'qr', html: qrSvg(inv.code) }),
        h('button', { class: 'btn go', style: { minWidth: '260px' }, onclick: scanBack }, 'Next: scan their code'),
        h('button', { class: 'btn ghost small', onclick: cancel }, 'Cancel'),
      );
    const scanBack = () => {
      const box = h('div', { class: 'scan' });
      ov.replaceChildren(
        h('h2', {}, 'Scan their code'),
        h('p', { class: 'sub' }, h('span', { class: 'num' }, '2'), 'Point your camera at the code on their phone'),
        box,
        h('button', { class: 'btn ghost small', onclick: () => (sc?.stop(), showCode()) }, 'Back'),
      );
      sc = scan(box, (code) => code.startsWith('G1|'));
      sc.result.then(
        async (code) => {
          try {
            await peer.accept(inv.id, code);
            ov.remove();
            this.sound.pop();
            toast('Connecting…');
            setTimeout(() => {
              if (!peer.opened(inv.id)) {
                peer.drop(inv.id);
                toast('That player did not connect. Check they are on your hotspot, then tap Add a player again.', 6000);
              }
            }, 15000);
          } catch (e) {
            toast((e as Error).message, 4000);
            showCode();
          }
        },
        (e) => {
          toast((e as Error).message, 5000);
          showCode();
        },
      );
    };
    showCode();
  }

  /** A guest of an iPhone host: scan the host's code, show ours back, and join when the link opens. */
  private joinWithCode(): void {
    if (typeof RTCPeerConnection === 'undefined' || !navigator.mediaDevices?.getUserMedia)
      return this.problem('This browser cannot join by code', 'Joining by code needs camera access and WebRTC, and the page must be opened over https.', { label: 'Back', run: () => this.landing() });
    const box = h('div', { class: 'scan' });
    let sc: Scanner | null = null;
    this.show(
      h(
        'div',
        { class: 'center stagger' },
        h('h2', {}, "Scan the host's code"),
        h('p', { class: 'sub', style: { maxWidth: '320px', margin: '8px 0 16px' } }, 'The host taps Add a player. Point your camera at the code on their phone.'),
        box,
        h('div', { style: { height: '16px' } }),
        h('button', { class: 'btn ghost small', onclick: () => (sc?.stop(), this.landing()) }, 'Back'),
      ),
      'scan',
    );
    sc = scan(box, (code) => code.startsWith('H1|'));
    sc.result.then(
      async (code) => {
        this.busy('Making your code…');
        const tr = new PeerGuest();
        let mine: string;
        try {
          mine = await tr.answer(code);
        } catch (e) {
          return this.problem('That code did not work', (e as Error).message, { label: 'Try again', run: () => this.joinWithCode() });
        }
        let first = true;
        // A dropped link cannot be reopened without new codes, so later tries report the loss.
        this.connect(() => (first ? ((first = false), tr) : { connect: (s) => void setTimeout(() => s.onClose(), 50), send() {}, close() {} }));
        this.show(
          h(
            'div',
            { class: 'center stagger' },
            h('h2', {}, 'Show this to the host'),
            h('p', { class: 'sub', style: { maxWidth: '320px', margin: '8px 0 16px' } }, 'They tap Next: scan their code and point their camera here.'),
            h('div', { class: 'qr', style: { width: 'min(78vw, 320px)', height: 'min(78vw, 320px)', padding: '12px' }, html: qrSvg(mine) }),
            h('p', { class: 'small', style: { marginTop: '14px' } }, 'You join the room as soon as they scan it.'),
          ),
          'answer',
        );
      },
      (e) => this.problem('Camera needed', (e as Error).message, { label: 'Try again', run: () => this.joinWithCode() }),
    );
  }

  private busy(msg: string): void {
    this.show(h('div', { class: 'center' }, h('div', { class: 'spin' }), h('p', { class: 'sub' }, msg)), 'busy');
  }

  private problem(title: string, msg: string, action?: { label: string; run: () => void }): void {
    this.show(
      h(
        'div',
        { class: 'center stagger' },
        h('div', {}, avatar('#9B5DE5', 90, 2, 'o')),
        h('h2', { style: { marginTop: '12px' } }, title),
        h('p', { class: 'sub', style: { maxWidth: '320px', marginTop: '8px' } }, msg),
        h('div', { style: { height: '24px' } }),
        action ? h('button', { class: 'btn', onclick: action.run }, action.label) : null,
      ),
      'problem',
    );
  }

  // ---------------------------------------------------------------- host: start a room on this phone

  private async createRoom(): Promise<void> {
    this.busy('Starting the hotspot…');
    let info: RoomInfo;
    try {
      info = await Hot.startRoom({ hotspot: true });
    } catch (e) {
      return this.problem('The room did not start', String((e as Error)?.message ?? e), { label: 'Try again', run: () => void this.createRoom() });
    }
    this.info = info;
    void Hot.keepAwake({ on: true }).catch(() => {});
    void Hot.addListener('hotspot', (d) => {
      if (!d.on) toast('The hotspot stopped. Players may drop off until it is back.', 5000);
    }).catch(() => {});
    const room = new Room({ name: WORDS[Math.floor(Math.random() * WORDS.length)], games: GAMES });
    this.room = room;
    // This phone's own player goes first, so it becomes the host seat.
    const local = new LocalHub();
    room.attach(local.host());
    room.run(60);
    await new Promise<void>((ok) => this.connect(() => local.client(), ok));
    room.attach(new HubHostTransport(`ws://127.0.0.1:${info.port}/ws?host=${encodeURIComponent(info.token)}`));
  }

  private async closeRoom(): Promise<void> {
    this.client?.close();
    this.client = null;
    this.stopBots?.();
    this.stopBots = null;
    this.room?.close();
    this.room = null;
    this.peer = null;
    this.stopStage();
    this.st = null;
    if (this.mode === 'native') {
      try {
        await Hot.stopRoom();
        await Hot.keepAwake({ on: false });
      } catch {
        /* already stopped */
      }
      this.home();
    } else this.landing();
  }

  // ---------------------------------------------------------------- joining and the room's messages

  private join(): void {
    this.busy('Joining…');
    this.fullscreen();
    this.connect(() => new HubClientTransport(`ws://${location.host}/ws`));
  }

  private fullscreen(): void {
    // Android browsers let a tap go full screen, which hides the address bar during games. iPhone ignores it.
    try {
      const el = document.documentElement as HTMLElement & { requestFullscreen?: (o?: unknown) => Promise<void> };
      if (!document.fullscreenElement && el.requestFullscreen)
        void el.requestFullscreen({ navigationUI: 'hide' }).then(() => (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock?.('portrait').catch(() => {})).catch(() => {});
    } catch {
      /* not offered */
    }
  }

  private connect(make: () => ClientTransport, welcomed?: () => void): void {
    this.client?.close();
    const resume = this.mode === 'guest' ? store.get('resume') || undefined : undefined;
    this.client = new RoomClient(
      make,
      this.name || 'Player',
      {
        welcome: () => {
          if (this.client?.resumeCode && this.mode === 'guest') store.set('resume', this.client.resumeCode);
          welcomed?.();
          welcomed = undefined;
        },
        refused: (why) => this.refused(why),
        lobby: (s) => this.onLobby(s),
        start: (game, seed, at, players, round) => this.onStart({ game, seed, at, players, round }),
        snap: (d, at) => {
          this.lastSnap = performance.now();
          this.stage?.view.snap(d, at);
        },
        ev: (d, at) => this.stage?.view.ev(d, at),
        end: (ranks, line) => this.onEnd(ranks, line),
        lost: () => this.problem('Lost the room', 'This phone could not reach the host. Check you are still on their Wi-Fi.', { label: 'Try again', run: () => location.reload() }),
      },
      undefined,
      resume,
    );
  }

  private refused(why: string): void {
    store.set('resume', '');
    const msg: Record<string, [string, string]> = {
      full: ['The room is full', 'This room already has 8 players. Ask the host to start another room.'],
      version: ['Update needed', "This page is a different version from the host's app. Reload it from the host's code."],
      name: ['Pick a name', 'That name did not work. Try another.'],
      kicked: ['You left the room', 'The host took you out of this room.'],
      started: ['A game is on', 'Wait a moment and try again.'],
    };
    const [t, m] = msg[why] ?? ['Could not join', why];
    this.problem(t, m, why === 'name' ? { label: 'Change name', run: () => this.home() } : why === 'kicked' ? undefined : { label: 'Try again', run: () => location.reload() });
  }

  private me(): PlayerInfo | undefined {
    return this.st?.players.find((p) => p.id === this.client?.you);
  }
  private get isHost(): boolean {
    return !!this.me()?.host;
  }

  private onLobby(s: LobbyState): void {
    const prev = this.st?.phase;
    this.st = s;
    const inGame = !!this.started && this.started.players.includes(this.client?.you ?? -1);
    switch (s.phase) {
      case 'lobby':
        if (this.screenKind === 'lobby' && this.lobbyView) this.lobbyView.update(s);
        else this.toLobby(prev === 'results' || prev === 'podium');
        break;
      case 'intro':
        if (!inGame) this.waiting();
        break;
      case 'play':
        if (inGame && this.stage && this.screenKind !== 'game') this.toGame();
        else if (!inGame && this.screenKind !== 'waiting') this.waiting();
        break;
      case 'results':
        if (!inGame && this.screenKind !== 'waiting') this.waiting();
        break;
      case 'podium':
        if (this.screenKind !== 'podium') this.podium();
        break;
    }
    this.updateCorner();
  }

  private toLobby(wiped: boolean): void {
    this.stopStage();
    this.started = null;
    const go = () => this.lobby();
    if (wiped) void wipe('#9B5DE5', go, reduced);
    else go();
  }

  // ---------------------------------------------------------------- lobby

  private lobby(): void {
    const st = this.st!;
    this.back.accent = '#FF4D6D';
    this.back.hotties = false;
    const host = this.isHost;
    const players = h('div', { class: 'players' });
    const swatches = h('div', { class: 'swatches' });
    const grid = h('div', { class: 'games' });
    const next = h('div');
    const dock = h('div', { class: 'dock col' });
    const joinBox = host && this.info ? this.joinPanel(this.info) : host && this.peer ? this.peerPanel() : null;
    const scoreNote = h('p', { class: 'small', style: { marginTop: '10px' } });
    const setJoin = (open: boolean) => {
      this.joinOpen = open;
      if (joinBox) joinBox.hidden = !open;
      if (joinToggle) joinToggle.textContent = open ? 'Hide join codes' : 'Show join codes';
    };
    const joinToggle =
      joinBox
        ? h('button', { class: 'btn ghost small', style: { alignSelf: 'flex-start', margin: '10px 0 0' }, onclick: () => {
            this.joinTouched = true;
            setJoin(!this.joinOpen);
          } })
        : null;

    const header = h(
      'div',
      { class: 'row', style: { marginBottom: '14px' } },
      h('div', { class: 'grow' }, h('h3', {}, `Room ${st.room}`), h('h2', {}, host ? 'Your party' : 'In the party')),
      h('button', { class: 'ic', 'aria-label': 'Sound', html: this.sound.muted ? ICON.mute : ICON.sound, onclick: (e: Event) => this.toggleMute(e.currentTarget as HTMLElement) }),
      host ? h('button', { class: 'ic', 'aria-label': 'Room menu', html: ICON.more, onclick: () => this.roomMenu() }) : null,
    );

    const cards = new Map<string, HTMLElement>();
    if (host) {
      GAME_LIST.forEach((g, i) => {
        const card = h(
          'button',
          { class: `gc${isDark(flat(g.accent)) ? ' dk' : ''}`, '--a': g.accent, '--af': flat(g.accent), onclick: () => this.pick(g) },
          this.gameIcon(g, i),
          h('span', { class: 'p' }, `${g.min}–${g.max} players`),
          h('div', { class: 'n' }, g.name),
          h('div', { class: 'k' }, g.kind),
          h('div', { class: 'b' }, g.blurb),
        );
        cards.set(g.id, card);
        grid.append(card);
      });
    }

    const update = (s: LobbyState) => {
      const me = s.players.find((p) => p.id === this.client?.you);
      const online = s.players.filter((p) => p.online);
      // players
      players.replaceChildren(
        ...s.players.map((p, i) =>
          h(
            'div',
            { class: `pl${p.id === me?.id ? ' me' : ''}${p.online ? '' : ' off'}${isDark(ink(COLORS[p.color])) ? ' dk' : ''}`, '--c': COLORS[p.color], '--ci': ink(COLORS[p.color]) },
            avatar(COLORS[p.color], 30, i),
            p.name,
            p.host ? h('span', { class: 'crown' }, 'HOST') : null,
            s.round > 0 ? h('span', { class: 'small' }, `${p.score}`) : null,
            host && !p.host ? h('button', { class: 'x', 'aria-label': `Remove ${p.name}`, onclick: () => this.kick(p) }, '×') : null,
          ),
        ),
      );
      // colours
      const used = new Set(s.players.filter((p) => p.id !== me?.id).map((p) => p.color));
      swatches.replaceChildren(
        ...COLORS.map((c, i) =>
          h('button', {
            class: `sw${me?.color === i ? ' on' : ''}${used.has(i) ? ' taken' : ''}`,
            '--c': c,
            '--ci': ink(c),
            'aria-label': `Colour ${i + 1}`,
            onclick: () => {
              this.sound.tap();
              this.client?.color(i);
            },
          }),
        ),
      );
      // games
      for (const [id, card] of cards) {
        const g = GAMES[id];
        card.classList.toggle('on', s.game === id);
        card.classList.toggle('no', online.length < g.min || online.length > g.max);
      }
      scoreNote.textContent = s.round > 0 ? `Party score after ${s.round} game${s.round === 1 ? '' : 's'} is next to each name.` : '';
      // up next (guests)
      if (!host) {
        const g = s.game ? GAMES[s.game] : null;
        const hostName = s.players.find((p) => p.host)?.name ?? 'The host';
        next.replaceChildren(
          g
            ? h(
                'div',
                { class: 'panel', '--a': g.accent, style: { background: flat(g.accent), color: isDark(flat(g.accent)) ? '#FFFFFF' : SHAPES.ink } },
                h('h3', { style: { color: 'inherit', opacity: '0.8' } }, 'Up next'),
                h('h2', { style: { marginTop: '4px' } }, g.name),
                h('p', { class: 'sub', style: { marginTop: '6px', color: 'inherit' } }, g.blurb),
              )
            : h('div', { class: 'panel row' }, h('div', { class: 'spin', style: { width: '28px', height: '28px', margin: '0', borderWidth: '4px' } }), h('p', { class: 'sub grow' }, `${hostName} is picking a game…`)),
        );
      }
      // dock (host)
      if (host) {
        const g = s.game ? GAMES[s.game] : null;
        const ok = !!g && online.length >= g.min && online.length <= g.max;
        const playable = GAME_LIST.filter((x) => online.length >= x.min && online.length <= x.max);
        dock.replaceChildren(
          h(
            'button',
            { class: 'btn go wide', disabled: !ok, onclick: () => this.startGame() },
            g ? (ok ? `Play ${g.name}` : online.length < g.min ? `${g.name} needs ${g.min} players` : `${g.name} takes up to ${g.max}`) : 'Pick a game',
          ),
          h('button', { class: 'btn ghost wide', disabled: playable.length < 2, onclick: () => this.startMix(playable) }, playable.length < 2 ? 'Party mix: needs more players' : `Party mix: ${Math.min(5, playable.length)} games in a row`),
        );
      }
      // Once friends are in, fold the codes away so the games are in reach (the button brings them back).
      if (this.info && !this.joinTouched && online.length > 1 && this.joinOpen) {
        this.joinTouched = true;
        setJoin(false);
      } else setJoin(this.joinOpen);
    };

    const el = h(
      'div',
      {},
      header,
      joinBox,
      joinToggle,
      h('div', { class: 'panel', style: { marginTop: '12px' } }, h('h3', { style: { marginBottom: '10px' } }, `Players`), players, scoreNote),
      h('div', { class: 'panel' }, h('h3', { style: { marginBottom: '10px', textAlign: 'center' } }, 'Your colour'), swatches),
      host ? h('div', { style: { marginTop: '16px' } }, h('h3', { style: { margin: '0 0 10px 4px' } }, 'Pick a game'), grid) : h('div', { style: { marginTop: '12px' } }, next),
      host ? dock : null,
    );
    this.show(el, 'lobby');
    this.lobbyView = { update };
    update(st);
  }

  private joinPanel(info: RoomInfo): HTMLElement {
    const url = `http://${info.ip}:${info.port}/`;
    const urlStep = (n: number) =>
      h(
        'div',
        { class: 'step' },
        h('div', { class: 'qr', html: qrSvg(url) }),
        h('div', {}, h('p', { class: 'sub' }, h('span', { class: 'num' }, String(n)), 'Scan to open Hot'), h('p', { class: 'big mono', style: { marginTop: '6px' } }, `${info.ip}:${info.port}`)),
      );
    const tips = h(
      'div',
      { class: 'tips' },
      h('p', {}, h('b', {}, 'Stay on this Wi-Fi. '), 'Phones may say it has no internet. On iPhone tap Use without internet if asked; on Android tap Stay connected.'),
      h('p', {}, h('b', {}, 'iPhone: '), 'open the page in Safari. Chrome on iPhone needs Settings, Chrome, Local Network turned on first.'),
      h('p', {}, h('b', {}, 'Page will not open? '), `On the guest phone open Wi-Fi settings, tap this network and find Router (iPhone) or Gateway (Android). Type that number then :${info.port} into the browser. Turning mobile data off can help too.`),
    );
    const panel = h('div', { class: 'panel join' });
    if (info.hotspot && info.ssid) {
      panel.append(
        h('h3', {}, 'Friends join in two scans'),
        h(
          'div',
          { class: 'step' },
          h('div', { class: 'qr', html: qrSvg(wifiCode(info.ssid, info.pass ?? '')) }),
          h(
            'div',
            {},
            h('p', { class: 'sub' }, h('span', { class: 'num' }, '1'), 'Scan to join Wi-Fi'),
            h('p', { class: info.ssid.length > 12 ? 'big long' : 'big', style: { marginTop: '6px' } }, info.ssid),
            h('p', { class: 'small mono', style: { marginTop: '2px' } }, `Password ${info.pass ?? ''}`),
          ),
        ),
        urlStep(2),
        tips,
      );
    } else {
      const why =
        info.why === 'permission'
          ? 'Hot needs the Nearby devices permission to start a hotspot. Allow it in Settings, Apps, Hot, Permissions, then close and reopen the room.'
          : info.why === 'off'
            ? "This phone's Wi-Fi is off, so Hot could not start its own hotspot."
            : 'Android would not start a hotspot for Hot on this phone.';
      panel.append(h('div', { class: 'note' }, `${why} You can still play: put everyone on the same Wi-Fi as this phone, or turn on this phone's hotspot in Settings and have friends join it. Then scan below.`), urlStep(1), tips);
    }
    panel.append(this.roomCheck(info, panel));
    return panel;
  }

  /** A live check of the room on the host: hotspot, the server answering on the address in the code, and who is connected. */
  private roomCheck(info: RoomInfo, panel: HTMLElement): HTMLElement {
    const line = (label: string) => {
      const dot = h('span', { class: 'dot' }), val = h('span', {}, '…');
      return { el: h('div', { class: 'chk' }, dot, h('span', { class: 'lbl' }, label), val), set: (ok: boolean | null, v: string) => ((dot.className = `dot ${ok === null ? '' : ok ? 'ok' : 'bad'}`), (val.textContent = v)) };
    };
    const hs = line('Hotspot'), sv = line('Room server'), gs = line('Friends connected');
    const other = h('p', { class: 'small mono' });
    const box = h('div', { class: 'check' }, hs.el, sv.el, gs.el, h('details', {}, h('summary', { class: 'small' }, 'Other addresses to type'), other));
    const tick = async () => {
      if (!box.isConnected) return clearInterval(timer);
      try {
        const st = await Hot.status();
        hs.set(st.hotspot, st.hotspot ? `On, ${info.ssid ?? ''}` : info.hotspot ? 'Stopped. Close and reopen the room' : 'Off');
        gs.set(st.guests > 0 ? true : null, String(st.guests));
        const all = (st.all ?? info.all ?? []).map((a) => `${a.ip}:${info.port}  (${a.iface})`);
        other.textContent = all.length ? all.join('\n') : 'None found';
        if (st.ip && st.ip !== info.ip) {
          // the hotspot's address changed or showed up late: redraw the codes with the new one
          info.ip = st.ip;
          if (this.info) this.info.ip = st.ip;
          panel.replaceWith(this.joinPanel(info));
          return clearInterval(timer);
        }
      } catch {
        /* status not available */
      }
      // ask our own server on the address in the code, the way a guest would
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 2500);
      try {
        await fetch(`http://${info.ip}:${info.port}/hub.json`, { mode: 'no-cors', cache: 'no-store', signal: ctl.signal });
        sv.set(true, `Answering at ${info.ip}:${info.port}`);
      } catch {
        sv.set(false, `Not answering at ${info.ip}:${info.port}`);
      } finally {
        clearTimeout(to);
      }
    };
    const timer = setInterval(() => void tick(), 3000);
    setTimeout(() => void tick(), 300);
    return box;
  }

  /** A game card's emblem: a simple cut-paper Bauhaus figure (one per game), on the card's accent block. */
  private gameIcon(g: GameDef, i: number): HTMLCanvasElement {
    const cv = h('canvas'), d = Math.min(2, devicePixelRatio || 1);
    cv.width = cv.height = 64 * d;
    const c = cv.getContext('2d')!;
    c.scale(d, d);
    const base = flat(g.accent), pal = [SHAPES.paper, SHAPES.sun, SHAPES.cobalt, SHAPES.tomato, SHAPES.mint, SHAPES.pink].filter((x) => x !== base);
    const A = pal[i % pal.length], B = pal[(i + 2) % pal.length], o = { line: 3, shadow: 3 };
    const k = i % 6;
    c.lineJoin = 'round';
    if (k === 0) {
      c.beginPath();
      c.arc(32, 30, 17, 0, Math.PI * 2);
      cut(c, A, o);
      c.beginPath();
      c.arc(32, 30, 17, -Math.PI / 2, Math.PI / 2);
      c.closePath();
      cut(c, B, { line: 3, shadow: 0 });
    } else if (k === 1) {
      c.beginPath();
      c.moveTo(32, 10);
      c.lineTo(52, 46);
      c.lineTo(12, 46);
      c.closePath();
      cut(c, A, o);
      c.beginPath();
      c.arc(32, 36, 7, 0, Math.PI * 2);
      cut(c, B, { line: 3, shadow: 0 });
    } else if (k === 2) {
      for (let j = 0; j < 3; j++) {
        c.beginPath();
        c.rect(14 + j * 13, 46 - (12 + j * 10), 10, 12 + j * 10);
        cut(c, j === 1 ? B : A, o);
      }
    } else if (k === 3) {
      c.beginPath();
      c.arc(32, 40, 20, Math.PI, 0);
      c.closePath();
      cut(c, A, o);
      c.beginPath();
      c.arc(32, 18, 7, 0, Math.PI * 2);
      cut(c, B, o);
    } else if (k === 4) {
      c.beginPath();
      c.moveTo(14, 46);
      c.arc(14, 46, 32, -Math.PI / 2, 0);
      c.closePath();
      cut(c, A, o);
      c.beginPath();
      c.rect(34, 12, 14, 14);
      cut(c, B, o);
    } else {
      c.beginPath();
      c.rect(12, 14, 36, 14);
      cut(c, A, o);
      c.beginPath();
      c.rect(20, 30, 36, 14);
      cut(c, B, o);
    }
    return cv;
  }

  private pick(g: GameDef): void {
    const n = this.st?.players.filter((p) => p.online).length ?? 0;
    this.sound.tap();
    if (n < g.min) toast(`${g.name} needs at least ${g.min} players.`);
    else if (n > g.max) toast(`${g.name} takes up to ${g.max} players.`);
    this.client?.command({ do: 'pick', game: g.id });
    this.showRules(g);
  }

  private rulesShown = '';
  private showRules(g: GameDef): void {
    if (this.rulesShown === g.id) return;
    this.rulesShown = g.id;
    toast(g.blurb, 3800);
  }

  private startGame(): void {
    this.sound.pop();
    this.client?.command({ do: 'start' });
  }

  private startMix(playable: GameDef[]): void {
    const pick = [...playable].sort(() => Math.random() - 0.5).slice(0, 5).map((g) => g.id);
    this.client?.command({ do: 'pick', game: pick[0] });
    this.client?.command({ do: 'queue', games: pick.slice(1) });
    this.client?.command({ do: 'start' });
  }

  private kick(p: PlayerInfo): void {
    sheet(`Remove ${p.name} from the room?`, [{ label: `Remove ${p.name}`, run: () => this.client?.command({ do: 'kick', id: p.id }) }]);
  }

  private roomMenu(): void {
    const items: { label: string; kind?: string; run: () => void }[] = [];
    if ((this.st?.round ?? 0) > 0) items.push({ label: 'Reset party scores', run: () => this.client?.command({ do: 'reset' }) });
    items.push({ label: 'Close the room', kind: '', run: () => void this.closeRoom() });
    sheet('Room', items);
  }

  private toggleMute(btn?: HTMLElement): void {
    this.sound.setMuted(!this.sound.muted);
    if (btn) btn.innerHTML = this.sound.muted ? ICON.mute : ICON.sound;
    this.updateCorner();
  }

  // ---------------------------------------------------------------- a game: intro, play, results

  private onStart(s: Started): void {
    this.started = s;
    this.ending = null;
    const me = this.client?.you ?? -1;
    if (!s.players.includes(me) || !this.st) return this.waiting();
    const def = GAMES[s.game];
    if (!def) return;
    if (this.st.phase === 'results') return; // back after the game ended: its results follow
    this.stopStage();
    const fx = new Fx();
    fx.reduced = reduced;
    const players = s.players.map((id) => {
      const p = this.st!.players.find((x) => x.id === id);
      return { id, name: p?.name ?? '?', color: COLORS[p?.color ?? 0] };
    });
    const client = this.client!;
    const ctx: ViewCtx = {
      me,
      players,
      seed: s.seed,
      seat: s.players.indexOf(me),
      send: (d) => client.input(d),
      clock: () => client.clock(),
      sound: this.sound,
      fx,
    };
    this.back.accent = def.accent;
    this.stage = new Stage(this.gameCanvas, def, ctx);
    this.lastSnap = performance.now();
    client.ready(s.round);
    if (this.st.phase === 'play') this.toGame();
    else void wipe(def.accent, () => this.intro(def, players), reduced);
  }

  private intro(def: GameDef, players: { id: number; name: string; color: string }[]): void {
    const me = this.client?.you;
    const count = h('div', { class: 'count' }, '');
    const ring = h('div', { class: 'cring' }, count);
    const who = def.table
      ? null
      : h('div', { class: 'who' }, ...players.slice(0, 8).map((p, i) => h('div', { class: `w${p.id === me ? ' me' : ''}` }, avatar(p.color, 30, i), h('span', {}, p.id === me ? 'You' : p.name.slice(0, 7)))));
    const order = def.table
      ? h(
          'div',
          {},
          h('p', { class: 'sub', style: { marginTop: '18px' } }, 'Put the phones side by side, edge to edge, left to right:'),
          h('div', { class: 'order' }, ...players.map((p) => h('div', { class: `ph${p.id === me ? ' me' : ''}`, '--c': p.color, '--ci': ink(p.color) }, p.name.slice(0, 6)))),
        )
      : null;
    this.show(
      h(
        'div',
        { class: 'center intro stagger', '--a': def.accent, '--ap': printInk(def.accent) },
        h('div', { class: 'kind' }, def.kind),
        h('div', { class: 'gname', 'data-t': def.name }, def.name),
        h('ol', { class: 'how' }, ...def.how.map((line, i) => h('li', {}, h('b', {}, String(i + 1)), line))),
        order,
        who,
        ring,
      ),
      'intro',
    );
    let lastN = -1;
    const tick = () => {
      if (!this.started || !this.client) return;
      const left = this.started.at - this.client.clock(), n = Math.max(0, Math.ceil(left / 1000));
      if (n !== lastN && n <= 3) {
        lastN = n;
        count.textContent = n > 0 ? String(n) : 'Go!';
        count.style.animation = 'none';
        void count.offsetWidth;
        count.style.animation = '';
        if (n <= 3) this.sound.countdown(n === 0);
      }
    };
    this.introTimer = setInterval(tick, 50);
    tick();
    this.updateCorner();
  }

  private toGame(): void {
    this.current?.classList.add('out');
    const old = this.current;
    setTimeout(() => old?.remove(), 300);
    this.current = null;
    this.screenKind = 'game';
    if (this.introTimer) {
      clearInterval(this.introTimer);
      this.introTimer = null;
    }
    this.gameCanvas.classList.add('on');
    this.back.paused = true;
    this.updateCorner();
    this.watchSync();
  }

  /** During play, a quiet sign when this phone has lost touch with the host, so a frozen picture never looks like the game. */
  private watchSync(): void {
    if (this.syncTimer) return;
    this.syncTimer = setInterval(() => {
      const playing = this.screenKind === 'game' && this.st?.phase === 'play' && !!this.stage;
      const lost = this.client && !this.client.connected;
      const late = performance.now() - this.lastSnap > 1200;
      const say = !playing || this.room ? '' : lost ? 'Reconnecting to the host…' : late ? 'Catching up with the host…' : '';
      if (!say) {
        this.syncChip?.classList.remove('on');
        if (!playing && this.syncTimer) {
          clearInterval(this.syncTimer);
          this.syncTimer = null;
        }
        return;
      }
      if (!this.syncChip) {
        this.syncChip = h('div', { class: 'sync', role: 'status' });
        document.body.append(this.syncChip);
      }
      this.syncChip.textContent = say;
      this.syncChip.classList.add('on');
    }, 300);
  }

  private stopStage(): void {
    this.stage?.stop();
    this.stage = null;
    this.gameCanvas.classList.remove('on');
    this.back.paused = false;
  }

  private onEnd(ranks: { id: number; place: number; points: number }[], line: string): void {
    this.ending = { ranks, line };
    const me = this.client?.you ?? -1;
    if (!this.started?.players.includes(me)) return;
    const mine = ranks.find((r) => r.id === me);
    const game = this.started;
    // Let the last moment of the game breathe, then sweep to the results. If the next game has already started
    // by then (a phone that was behind), leave it alone.
    setTimeout(() => {
      if (this.started !== game) return;
      void wipe(this.stage ? GAMES[game.game]?.accent ?? '#FF4D6D' : '#FF4D6D', () => {
        if (this.started !== game) return;
        this.stopStage();
        this.results();
      }, reduced);
    }, 700);
    if (mine?.place === 1) this.sound.win();
  }

  private results(): void {
    const e = this.ending;
    if (!e || !this.st) return;
    const me = this.client?.you;
    const def = this.started ? GAMES[this.started.game] : null;
    const rows = [...e.ranks].sort((a, b) => a.place - b.place);
    const first = rows.filter((r) => r.place === 1).length;
    this.show(
      h(
        'div',
        { class: 'center', '--a': def?.accent ?? '#FF4D6D' },
        h('h3', {}, def ? def.name : 'Results'),
        h('h2', { style: { marginTop: '6px', maxWidth: '340px' } }, e.line),
        h(
          'div',
          { class: 'ranks' },
          ...rows.map((r, i) => {
            const p = this.st!.players.find((x) => x.id === r.id);
            const col = COLORS[p?.color ?? 0];
            return h(
              'div',
              { class: `rk m${Math.min(r.place, 4)}${r.place === 1 && first < rows.length ? ' p1' : ''}${r.id === me ? ' me' : ''}`, style: { animationDelay: `${0.15 + i * 0.09}s` } },
              h('div', { class: 'pos' }, `${r.place}`),
              h('div', { class: 'av' }, avatar(col, 34, i, r.place === 1 ? 'o' : 'smile'), r.place === 1 && first < rows.length ? h('span', { class: 'cr', html: CROWN }) : null),
              h('div', {}, r.id === me ? `${p?.name ?? '?'} (you)` : p?.name ?? '?', h('div', { class: 'tot' }, `${p?.score ?? 0} party points`)),
              h('div', { class: 'pts' }, `+${r.points}`),
            );
          }),
        ),
        h('p', { class: 'small', style: { marginTop: '18px' } }, this.st.queue.length ? 'Next game coming up…' : 'Back to the lobby in a moment…'),
      ),
      'results',
    );
    this.back.accent = def?.accent ?? '#FF4D6D';
    if (rows.some((r) => r.place === 1 && first < rows.length)) this.back.fx.confetti(innerWidth, 90);
  }

  private podium(): void {
    this.stopStage();
    const st = this.st!;
    const sorted = [...st.players].sort((a, b) => b.score - a.score);
    const top = sorted.slice(0, 3);
    const order = [top[1], top[0], top[2]];
    const heights = [110, 150, 80];
    const places = [2, 1, 3];
    const me = this.client?.you;
    this.back.accent = '#FFD23F';
    const el = h(
      'div',
      { class: 'center' },
      h('h3', {}, 'Party over'),
      h('h2', { style: { marginTop: '6px' } }, top[0] ? `${top[0].name} wins the party!` : 'What a party'),
      h(
        'div',
        { class: 'podium' },
        ...order.map((p, i) =>
          p
            ? h(
                'div',
                { class: 'pod', '--c': COLORS[p.color], '--ci': ink(COLORS[p.color]) },
                avatar(COLORS[p.color], 72, i, places[i] === 1 ? 'o' : 'smile'),
                h('div', { class: 'nm' }, p.name),
                h('div', { class: 'sc' }, `${p.score} pts`),
                h('div', { class: `blk${isDark(ink(COLORS[p.color])) ? ' dk' : ''}`, style: { height: `${heights[i]}px`, animationDelay: `${0.2 + (2 - places[i]) * -0.0 + places[i] * 0.18}s` } }, String(places[i])),
              )
            : h('div', { class: 'pod' }),
        ),
      ),
      sorted.length > 3
        ? h('p', { class: 'sub', style: { marginTop: '14px' } }, sorted.slice(3).map((p, i) => `${i + 4}. ${p.name} ${p.score}`).join('   '))
        : null,
      h('div', { style: { height: '24px' } }),
      this.isHost ? h('button', { class: 'btn go', onclick: () => this.client?.command({ do: 'lobby' }) }, 'Back to the lobby') : h('p', { class: 'small' }, 'The host takes everyone back to the lobby.'),
    );
    void wipe('#FFD23F', () => {
      this.show(el, 'podium');
      this.back.fx.confetti(innerWidth, 140);
      if (top[0]?.id === me) this.sound.win();
    }, reduced);
  }

  private waiting(): void {
    if (this.screenKind === 'waiting') return;
    const g = this.st?.game ? GAMES[this.st.game] : null;
    this.show(
      h(
        'div',
        { class: 'center stagger', '--a': g?.accent ?? '#4CC9F0', '--af': flat(g?.accent ?? '#4CC9F0') },
        h('div', { class: 'radar' }, avatar(g?.accent ?? '#4CC9F0', 90, 3, 'o')),
        g ? h('div', { class: `kind-chip${isDark(flat(g.accent)) ? ' dk' : ''}` }, g.kind) : null,
        h('h2', { style: { marginTop: '10px' } }, g ? `${g.name} is on` : 'A game is on'),
        h('p', { class: 'sub', style: { marginTop: '8px', maxWidth: '300px' } }, "You're in the room. You'll play in the next game."),
        this.started && this.st
          ? h('div', { class: 'players', style: { justifyContent: 'center', marginTop: '18px', maxWidth: '340px' } },
              ...this.started.players.map((id, i) => {
                const p = this.st!.players.find((x) => x.id === id);
                return p ? h('div', { class: 'pl', '--c': COLORS[p.color], '--ci': ink(COLORS[p.color]) }, avatar(COLORS[p.color], 30, i), p.name) : null;
              }))
          : null,
      ),
      'waiting',
    );
  }

  // ---------------------------------------------------------------- corner buttons during games

  private updateCorner(): void {
    const inGame = this.screenKind === 'game' || this.screenKind === 'intro';
    if (!inGame) {
      this.corner?.remove();
      this.corner = null;
      return;
    }
    if (!this.corner) {
      // One small pull tab on the right edge, so it never covers a game's scores or titles at the top.
      this.corner = h('div', { class: 'corner tab' });
      document.body.append(this.corner);
    }
    const open = () => {
      const items: { label: string; kind?: string; run: () => void }[] = [{ label: this.sound.muted ? 'Turn sound on' : 'Turn sound off', run: () => this.toggleMute() }];
      if (this.isHost)
        items.push({ label: 'Skip this game', run: () => this.client?.command({ do: 'skip' }) }, { label: 'Everyone back to the lobby', run: () => this.client?.command({ do: 'lobby' }) });
      sheet('This game', items);
    };
    this.corner.replaceChildren(h('button', { class: 'ic', 'aria-label': 'Game menu', html: ICON.more, onclick: open }));
  }

  /** The phone's back button (or swipe) should not drop anyone out of a party by accident. */
  private guardBack(): void {
    try {
      history.pushState({ hot: 1 }, '');
      addEventListener('popstate', () => {
        history.pushState({ hot: 1 }, '');
        if (this.room && this.isHost) sheet('Leave the party?', [{ label: 'Close the room', run: () => void this.closeRoom() }]);
        else if (this.client) toast('You are still in the room. Close the tab to leave.');
      });
    } catch {
      /* no history */
    }
  }
}
