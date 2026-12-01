// Reading the controls: keyboard, gamepad and touch, folded into one set of numbers per player.

import { emptyControls, type Controls } from './controls';
export { emptyControls, type Controls };

const down = new Set<string>();
const pressed = new Set<string>();

addEventListener('keydown', (e) => {
  if (e.repeat) return;
  down.add(e.code);
  pressed.add(e.code);
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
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
}
const touch: TouchState = { steerId: null, steerX0: 0, steer: 0, gas: false, brake: false, drift: false };
let touchSeen = false;

function buttonAt(x: number, y: number): 'gas' | 'brake' | 'drift' | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const b = el?.closest('[data-touch]') as HTMLElement | null;
  return (b?.dataset.touch as 'gas' | 'brake' | 'drift') ?? null;
}

function refreshTouchButtons(e: TouchEvent) {
  touch.gas = touch.brake = touch.drift = false;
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

/** The first player's controls: every keyboard layout, the first gamepad and touch together. */
export function readControls(): Controls {
  const c = emptyControls();
  // keyboard
  if (any('KeyW', 'ArrowUp')) c.throttle = 1;
  if (any('KeyS', 'ArrowDown')) c.brake = 1;
  c.steer = (any('KeyD', 'ArrowRight') ? 1 : 0) - (any('KeyA', 'ArrowLeft') ? 1 : 0);
  c.handbrake = any('Space', 'ShiftLeft', 'ShiftRight');
  c.reset = pressed.has('KeyR');

  // gamepad
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) {
    if (!p || !p.connected) continue;
    const b = (i: number) => p.buttons[i]?.value ?? 0;
    const sx = deadzone(p.axes[0] ?? 0);
    if (Math.abs(sx) > Math.abs(c.steer)) c.steer = sx;
    if (b(14) > 0.5) c.steer = -1;
    if (b(15) > 0.5) c.steer = 1;
    c.throttle = Math.max(c.throttle, b(7), b(0));
    c.brake = Math.max(c.brake, b(6));
    if (b(1) > 0.5 || b(5) > 0.5) c.handbrake = true;
    const r = b(3) > 0.5;
    if (r && !padResetHeld) c.reset = true;
    padResetHeld = r;
    break;
  }

  // touch
  if (touchSeen) {
    if (touch.steerId !== null && Math.abs(touch.steer) > Math.abs(c.steer)) c.steer = touch.steer;
    if (touch.gas) c.throttle = 1;
    if (touch.brake) c.brake = 1;
    if (touch.drift) c.handbrake = true;
  }

  pressed.clear();
  return c;
}

export function keyPressed(code: string) {
  return down.has(code);
}
