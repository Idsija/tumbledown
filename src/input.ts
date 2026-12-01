// Reading the controls: keyboard, gamepad and touch, folded into one set of numbers per player.

import { emptyControls, type Controls } from './controls';
export { emptyControls, type Controls };

const down = new Set<string>();
const pressed = new Set<string>();

addEventListener('keydown', (e) => {
  if (e.repeat) return;
  down.add(e.code);
  pressed.add(e.code);
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Slash', 'Quote'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => down.delete(e.code));
addEventListener('blur', () => down.clear());

const any = (...codes: string[]) => codes.some((c) => down.has(c));

// ---- touch: left half of the screen steers (drag left/right), right half has gas, brake and drift ----
interface TouchState {
  steerId: number | null;
  steerX0: number;
  steer: number;
  gas: boolean;
  brake: boolean;
  drift: boolean;
  fire: boolean;
}
const touch: TouchState = { steerId: null, steerX0: 0, steer: 0, gas: false, brake: false, drift: false, fire: false };
let touchSeen = false;

type TouchButton = 'gas' | 'brake' | 'drift' | 'fire';
function buttonAt(x: number, y: number): TouchButton | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const b = el?.closest('[data-touch]') as HTMLElement | null;
  return (b?.dataset.touch as TouchButton) ?? null;
}

function refreshTouchButtons(e: TouchEvent) {
  touch.gas = touch.brake = touch.drift = touch.fire = false;
  for (const t of Array.from(e.touches)) {
    if (t.identifier === touch.steerId) continue;
    const b = buttonAt(t.clientX, t.clientY);
    if (b) touch[b] = true;
  }
}

addEventListener(
  'touchstart',
  (e) => {
    touchSeen = true;
    document.body.classList.add('touch');
    // taps on the menu and buttons are clicks, not driving
    if (e.target instanceof Element && e.target.closest('button, .menu')) return;
    for (const t of Array.from(e.changedTouches)) {
      if (t.clientX < innerWidth * 0.5 && touch.steerId === null && !buttonAt(t.clientX, t.clientY)) {
        touch.steerId = t.identifier;
        touch.steerX0 = t.clientX;
        touch.steer = 0;
      }
    }
    refreshTouchButtons(e);
    if (e.cancelable) e.preventDefault();
  },
  { passive: false },
);
addEventListener(
  'touchmove',
  (e) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === touch.steerId) {
        const span = Math.min(innerWidth, innerHeight) * 0.16;
        touch.steer = Math.max(-1, Math.min(1, (t.clientX - touch.steerX0) / span));
      }
    }
    refreshTouchButtons(e);
    if (e.cancelable) e.preventDefault();
  },
  { passive: false },
);
const touchEnd = (e: TouchEvent) => {
  for (const t of Array.from(e.changedTouches)) {
    if (t.identifier === touch.steerId) {
      touch.steerId = null;
      touch.steer = 0;
    }
  }
  refreshTouchButtons(e);
};
addEventListener('touchend', touchEnd);
addEventListener('touchcancel', touchEnd);

export const usesTouch = () => touchSeen;

function deadzone(v: number, d = 0.15) {
  const a = Math.abs(v);
  return a < d ? 0 : (Math.sign(v) * (a - d)) / (1 - d);
}

let padResetHeld = false;

/** One player's controls. With one person playing, player 0 gets every key, the first gamepad and touch; with two,
 * player 0 has W A S D, Space to drift and E or F to fire (and the first gamepad and touch), player 1 the arrows,
 * Enter or right Shift to drift and / or ' to fire (and the second gamepad). */
export function readControls(player = 0, split = false): Controls {
  const c = emptyControls();
  const p1 = player === 0;
  const up = split ? (p1 ? any('KeyW') : any('ArrowUp')) : any('KeyW', 'ArrowUp');
  const dn = split ? (p1 ? any('KeyS') : any('ArrowDown')) : any('KeyS', 'ArrowDown');
  const lt = split ? (p1 ? any('KeyA') : any('ArrowLeft')) : any('KeyA', 'ArrowLeft');
  const rt = split ? (p1 ? any('KeyD') : any('ArrowRight')) : any('KeyD', 'ArrowRight');
  const hb = split
    ? p1
      ? any('Space', 'ShiftLeft')
      : any('Enter', 'ShiftRight', 'NumpadEnter')
    : any('Space', 'ShiftLeft', 'ShiftRight');
  const fire = split
    ? p1
      ? any('KeyE', 'KeyF', 'KeyQ', 'ControlLeft')
      : any('Slash', 'Quote', 'Period', 'ControlRight', 'Numpad0')
    : any('KeyE', 'KeyF', 'KeyQ', 'ControlLeft', 'ControlRight', 'Slash', 'KeyX');
  if (up) c.throttle = 1;
  if (dn) c.brake = 1;
  c.steer = (rt ? 1 : 0) - (lt ? 1 : 0);
  c.handbrake = hb;
  c.fire = fire;
  c.reset = p1 && pressed.has('KeyR');

  // gamepad: the n-th connected pad belongs to player n
  const pads = (navigator.getGamepads ? Array.from(navigator.getGamepads()) : []).filter((p) => p && p.connected) as Gamepad[];
  const p = pads[player];
  if (p) {
    const b = (i: number) => p.buttons[i]?.value ?? 0;
    const sx = deadzone(p.axes[0] ?? 0);
    if (Math.abs(sx) > Math.abs(c.steer)) c.steer = sx;
    if (b(14) > 0.5) c.steer = -1;
    if (b(15) > 0.5) c.steer = 1;
    c.throttle = Math.max(c.throttle, b(7), b(0));
    c.brake = Math.max(c.brake, b(6));
    if (b(1) > 0.5 || b(5) > 0.5) c.handbrake = true;
    if (b(2) > 0.5 || b(4) > 0.5) c.fire = true;
    if (p1) {
      const r = b(3) > 0.5;
      if (r && !padResetHeld) c.reset = true;
      padResetHeld = r;
    }
  }

  // touch is the first player's
  if (touchSeen && p1) {
    if (touch.steerId !== null && Math.abs(touch.steer) > Math.abs(c.steer)) c.steer = touch.steer;
    if (touch.gas) c.throttle = 1;
    if (touch.brake) c.brake = 1;
    if (touch.drift) c.handbrake = true;
    if (touch.fire) c.fire = true;
  }
  return c;
}

/** Forget the one-shot key presses; call once per physics step after reading every player. */
export function endControls() {
  pressed.clear();
}

/** A key pressed since the last endControls (for menus). */
export function wasPressed(code: string) {
  return pressed.has(code);
}

/** Start or Enter on any gamepad. */
export function padStartPressed() {
  const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
  return pads.some((p) => p && p.connected && ((p.buttons[9]?.pressed ?? false) || (p.buttons[0]?.pressed ?? false)));
}

export function keyPressed(code: string) {
  return down.has(code);
}
