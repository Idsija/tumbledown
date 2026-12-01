// An online game's seats: who is in it, which car each person drives, and the messages that pass between them.
// The host keeps the list and hands out seats (the host drives car 0, guests 1 to 3 as they arrive); a guest only
// listens to the host.

import { openLink, type Link } from './link';
import { packControls, unpackControls } from './sync';
import { emptyControls, type Controls } from '../controls';

/** letters that can't be mistaken for each other when read out */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';
export const newCode = () => Array.from({ length: 5 }, () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)]).join('');
export const cleanCode = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 5);

export interface Seat {
  id: string;
  slot: number;
}

export interface SessionEvents {
  /** the seats changed */
  seats?: () => void;
  /** a guest: the host started a match (or a rematch) */
  started?: () => void;
  /** a guest: a snapshot from the host */
  snap?: (raw: string) => void;
  /** a host: a guest left; their car goes back to the computer */
  left?: (slot: number) => void;
  /** a guest: the host is gone, or the game is full */
  over?: (why: string) => void;
}

export class Session {
  seats: Seat[] = [];
  started = false;
  hostId = '';
  /** the host: each seat's latest controls (fire and reset are held until read) */
  private inputs: Controls[] = [0, 1, 2, 3].map(() => emptyControls());
  private latch: { fire: boolean; reset: boolean }[] = [0, 1, 2, 3].map(() => ({ fire: false, reset: false }));
  events: SessionEvents = {};
  private helloT = 0;

  private constructor(
    readonly role: 'host' | 'guest',
    readonly code: string,
    readonly link: Link,
  ) {}

  get mySlot() {
    return this.seats.find((s) => s.id === this.link.selfId)?.slot ?? -1;
  }

  static async host(code: string) {
    const s = new Session('host', code, await openLink(code));
    s.hostId = s.link.selfId;
    s.seats = [{ id: s.link.selfId, slot: 0 }];
    const L = s.link;
    L.on('hello', (_d, from) => s.welcome(from));
    L.onJoin((id) => L.send('lobby', s.lobby(), id));
    L.onLeave((id) => {
      const seat = s.seats.find((x) => x.id === id);
      if (!seat) return;
      s.seats = s.seats.filter((x) => x !== seat);
      s.inputs[seat.slot] = emptyControls();
      s.broadcastLobby();
      s.events.left?.(seat.slot);
      s.events.seats?.();
    });
    L.on('in', (d, from) => {
      const seat = s.seats.find((x) => x.id === from);
      if (!seat || !Array.isArray(d)) return;
      const c = unpackControls(d as number[]);
      s.inputs[seat.slot] = c;
      // a tap shorter than the time between messages still counts
      if (c.fire) s.latch[seat.slot].fire = true;
      if (c.reset) s.latch[seat.slot].reset = true;
    });
    return s;
  }

  static async join(code: string) {
    const s = new Session('guest', code, await openLink(code));
    const L = s.link;
    L.onJoin((id) => L.send('hello', {}, id));
    L.on('lobby', (d, from) => {
      const l = d as { seats: [string, number][]; started: boolean; full?: boolean };
      s.hostId = from;
      s.seats = l.seats.map(([id, slot]) => ({ id, slot }));
      if (l.full && s.mySlot < 0) {
        s.events.over?.('That game is full (four cars).');
        return;
      }
      const was = s.started;
      s.started = l.started;
      s.events.seats?.();
      if (l.started && !was) s.events.started?.();
    });
    L.on('snap', (d, from) => {
      if (from === s.hostId && typeof d === 'string') s.events.snap?.(d);
    });
    L.onLeave((id) => {
      if (id === s.hostId) s.events.over?.('The host has left the game.');
    });
    return s;
  }

  /** a guest keeps saying hello until the host answers (it may not have seen us yet) */
  tick(dt: number) {
    if (this.role !== 'guest' || this.hostId) return;
    this.helloT -= dt;
    if (this.helloT <= 0) {
      this.helloT = 1;
      this.link.send('hello', {});
    }
  }

  private lobby() {
    return { seats: this.seats.map((x) => [x.id, x.slot]), started: this.started, full: this.seats.length >= 4 };
  }

  private broadcastLobby() {
    this.link.send('lobby', this.lobby());
  }

  /** the host seats a newcomer in the first free car */
  private welcome(id: string) {
    if (!this.seats.some((x) => x.id === id)) {
      const free = [1, 2, 3].find((k) => !this.seats.some((x) => x.slot === k));
      if (free !== undefined) {
        this.seats.push({ id, slot: free });
        this.events.seats?.();
      }
    }
    this.broadcastLobby();
  }

  /** the host: start (or restart) the match for everyone seated */
  start() {
    this.started = true;
    this.broadcastLobby();
  }

  /** the host: back to the lobby */
  stop() {
    this.started = false;
    this.broadcastLobby();
  }

  /** the host: what the person in this seat asks for this step */
  controls(slot: number): Controls {
    const c = { ...this.inputs[slot] };
    const l = this.latch[slot];
    if (l.fire) c.fire = true;
    if (l.reset) c.reset = true;
    l.fire = l.reset = false;
    return c;
  }

  /** the host: everyone's picture */
  sendSnap(raw: string) {
    if (this.seats.length > 1) this.link.send('snap', raw);
  }

  /** a guest: my controls */
  sendControls(c: Controls) {
    if (this.hostId) this.link.send('in', packControls(c), this.hostId);
  }

  leave() {
    this.link.leave();
  }
}
