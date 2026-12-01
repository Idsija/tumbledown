// The wire between players. A room is named by a short code; everyone who opens the same code finds each other and
// can send small messages, to everyone or to one player.
//
// Online it is WebRTC, browser to browser (through Trystero, which uses public Nostr relays only to introduce the
// browsers to each other; the game's own messages never pass through them). For testing on one machine there is a
// stand-in over BroadcastChannel, which links tabs of the same browser: add `?net=local` to the address.

export interface Link {
  readonly selfId: string;
  /** send to everyone, or to one player */
  send(type: string, data: unknown, to?: string): void;
  on(type: string, fn: (data: unknown, from: string) => void): void;
  onJoin(fn: (id: string) => void): void;
  onLeave(fn: (id: string) => void): void;
  leave(): void;
}

type Msg = { t: string; d: unknown };

class Hub {
  private handlers = new Map<string, ((data: unknown, from: string) => void)[]>();
  protected joins: ((id: string) => void)[] = [];
  protected leaves: ((id: string) => void)[] = [];
  on(type: string, fn: (data: unknown, from: string) => void) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type)!.push(fn);
  }
  onJoin(fn: (id: string) => void) {
    this.joins.push(fn);
  }
  onLeave(fn: (id: string) => void) {
    this.leaves.push(fn);
  }
  protected deliver(m: Msg, from: string) {
    for (const fn of this.handlers.get(m.t) ?? []) fn(m.d, from);
  }
}

/** Tabs of one browser, over BroadcastChannel; players who go quiet for eight seconds count as gone. */
class LocalLink extends Hub implements Link {
  readonly selfId = Math.random().toString(36).slice(2, 10);
  private ch: BroadcastChannel;
  private seen = new Map<string, number>();
  private beat: number;

  constructor(room: string) {
    super();
    this.ch = new BroadcastChannel('tumbledown-' + room);
    this.ch.onmessage = (e) => {
      const m = e.data as { k: string; from: string; to?: string; t?: string; d?: unknown };
      if (m.from === this.selfId || (m.to && m.to !== this.selfId)) return;
      const known = this.seen.has(m.from);
      this.seen.set(m.from, performance.now());
      if (m.k === 'bye') {
        this.seen.delete(m.from);
        for (const fn of this.leaves) fn(m.from);
        return;
      }
      if (!known) {
        for (const fn of this.joins) fn(m.from);
        // say hello back, so the newcomer learns about us at once
        this.ch.postMessage({ k: 'hi', from: this.selfId });
      }
      if (m.k === 'm') this.deliver({ t: m.t!, d: m.d }, m.from);
    };
    let lastBeat = performance.now();
    this.beat = window.setInterval(() => {
      this.ch.postMessage({ k: 'hi', from: this.selfId });
      const now = performance.now();
      // if this page itself was held up (a slow frame, a hidden tab), nobody's silence counts against them
      if (now - lastBeat > 2500) for (const id of this.seen.keys()) this.seen.set(id, now);
      lastBeat = now;
      for (const [id, t] of this.seen)
        if (now - t > 8000) {
          this.seen.delete(id);
          for (const fn of this.leaves) fn(id);
        }
    }, 1000);
    addEventListener('pagehide', () => this.leave());
    setTimeout(() => this.ch.postMessage({ k: 'hi', from: this.selfId }), 50);
  }
  send(type: string, data: unknown, to?: string) {
    this.ch.postMessage({ k: 'm', from: this.selfId, to, t: type, d: data });
  }
  leave() {
    clearInterval(this.beat);
    try {
      this.ch.postMessage({ k: 'bye', from: this.selfId });
      this.ch.close();
    } catch {
      /* already closed */
    }
  }
}

/** Browser to browser over WebRTC. */
async function p2pLink(room: string): Promise<Link> {
  const { joinRoom } = await import('trystero');
  // tests on one machine can point it at their own relay: ?relay=ws://localhost:7447
  const relay = new URLSearchParams(location.search).get('relay');
  const config = { appId: 'idsija.github.io/tumbledown', identity: 'none' as const, password: 'tumbledown-' + room, ...(relay ? { relayConfig: { urls: [relay] } } : {}) };
  const r = joinRoom(config, 'tumbledown-' + room);
  const self = await r.getSelf();
  const act = r.makeAction<string>('m');
  const hub = new (class extends Hub implements Link {
    readonly selfId = self.peerId;
    send(type: string, data: unknown, to?: string) {
      void act.send(JSON.stringify({ t: type, d: data }), to ? { target: to } : undefined).catch(() => {});
    }
    leave() {
      void r.leave();
    }
    take(raw: string, from: string) {
      try {
        this.deliver(JSON.parse(raw) as Msg, from);
      } catch {
        /* not ours */
      }
    }
    joined(id: string) {
      for (const fn of this.joins) fn(id);
    }
    left(id: string) {
      for (const fn of this.leaves) fn(id);
    }
  })();
  act.onMessage((raw, ctx) => hub.take(raw, ctx.peerId));
  r.onPeerJoin(({ peerId }) => hub.joined(peerId));
  r.onPeerLeave(({ peerId }) => hub.left(peerId));
  return hub;
}

export const netKind = () => (new URLSearchParams(location.search).get('net') === 'local' ? 'local' : 'p2p');

/** Can this page reach other players at all? A page shown inside Claude's sandbox can't (it may not open
 * connections of its own), and nor can a browser without WebRTC. */
export const canGoOnline = () => netKind() === 'local' || (typeof RTCPeerConnection !== 'undefined' && !/claude|anthropic/i.test(location.hostname));

export async function openLink(room: string): Promise<Link> {
  return netKind() === 'local' ? new LocalLink(room) : p2pLink(room);
}
