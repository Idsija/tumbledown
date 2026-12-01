// Sound, made in code with the Web Audio API: an engine that climbs through its gears, tyres that hiss on dirt
// when they slide, thumps for landings and knocks, and a soft bed of wind and birdsong. It starts on the first key
// press or tap, as browsers ask.

let ctx: AudioContext | null = null;
let master: GainNode;
let eng: { o1: OscillatorNode; o2: OscillatorNode; f: BiquadFilterNode; g: GainNode } | null = null;
let skid: { g: GainNode; f: BiquadFilterNode } | null = null;
let windG: GainNode;
let muted = false;

function noiseBuffer(c: AudioContext, seconds = 2) {
  const b = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

export function startAudio() {
  if (ctx) {
    if (ctx.state === 'suspended') void ctx.resume();
    return;
  }
  try {
    ctx = new AudioContext();
  } catch {
    return;
  }
  const c = ctx;
  master = c.createGain();
  master.gain.value = muted ? 0 : 0.55;
  master.connect(c.destination);

  // engine: two detuned oscillators through a low-pass that opens with the throttle
  const o1 = c.createOscillator(),
    o2 = c.createOscillator(),
    f = c.createBiquadFilter(),
    g = c.createGain();
  o1.type = 'sawtooth';
  o2.type = 'square';
  f.type = 'lowpass';
  f.frequency.value = 600;
  f.Q.value = 2;
  g.gain.value = 0;
  const g2 = c.createGain();
  g2.gain.value = 0.35;
  o1.connect(f);
  o2.connect(g2).connect(f);
  f.connect(g).connect(master);
  o1.start();
  o2.start();
  eng = { o1, o2, f, g };

  // tyres sliding on dirt: band-passed noise
  const ns = c.createBufferSource();
  ns.buffer = noiseBuffer(c);
  ns.loop = true;
  const sf = c.createBiquadFilter();
  sf.type = 'bandpass';
  sf.frequency.value = 900;
  sf.Q.value = 0.7;
  const sg = c.createGain();
  sg.gain.value = 0;
  ns.connect(sf).connect(sg).connect(master);
  ns.start();
  skid = { g: sg, f: sf };

  // wind in the grass
  const wn = c.createBufferSource();
  wn.buffer = noiseBuffer(c, 3);
  wn.loop = true;
  const wf = c.createBiquadFilter();
  wf.type = 'lowpass';
  wf.frequency.value = 380;
  windG = c.createGain();
  windG.gain.value = 0.05;
  wn.connect(wf).connect(windG).connect(master);
  wn.start();
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.55;
  return muted;
}

let chirpT = 2;
/** Called every frame with the player's car. */
export function updateAudio(dt: number, speed: number, throttle: number, slip: number, airborne: boolean) {
  if (!ctx || !eng || !skid) return;
  const t = ctx.currentTime;
  // a pretend gearbox: revs climb through each gear and drop at the change
  const gears = [0, 9, 17, 25, 33, 40];
  let gear = 0;
  while (gear < gears.length - 2 && speed > gears[gear + 1]) gear++;
  const lo = gears[gear],
    hi = gears[gear + 1];
  const rev = Math.min(1.1, (speed - lo) / (hi - lo));
  const rpm = (airborne ? 0.9 : 0.25 + rev * 0.75) * (0.6 + throttle * 0.4);
  const base = 48 + rpm * 120 + gear * 6;
  eng.o1.frequency.setTargetAtTime(base, t, 0.04);
  eng.o2.frequency.setTargetAtTime(base * 0.5 + 1.5, t, 0.04);
  eng.f.frequency.setTargetAtTime(300 + throttle * 1400 + rpm * 600, t, 0.06);
  eng.g.gain.setTargetAtTime(0.11 + throttle * 0.11, t, 0.08);
  skid.g.gain.setTargetAtTime(Math.min(0.35, slip * Math.min(1, speed / 12) * 0.4), t, 0.05);
  skid.f.frequency.setTargetAtTime(700 + speed * 18, t, 0.1);
  windG.gain.setTargetAtTime(0.035 + Math.min(0.06, speed * 0.0018), t, 0.3);
  // birdsong now and then
  chirpT -= dt;
  if (chirpT < 0) {
    chirpT = 1.5 + Math.random() * 4;
    chirp();
  }
}

function chirp() {
  if (!ctx) return;
  const c = ctx,
    t = c.currentTime;
  const n = 2 + Math.floor(Math.random() * 4);
  const base = 2600 + Math.random() * 1800;
  for (let i = 0; i < n; i++) {
    const o = c.createOscillator(),
      g = c.createGain();
    o.type = 'sine';
    const s = t + i * 0.09;
    o.frequency.setValueAtTime(base, s);
    o.frequency.exponentialRampToValueAtTime(base * (1.3 + Math.random() * 0.4), s + 0.05);
    g.gain.setValueAtTime(0, s);
    g.gain.linearRampToValueAtTime(0.025, s + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.07);
    o.connect(g).connect(master);
    o.start(s);
    o.stop(s + 0.08);
  }
}

/** A thump: a landing or a knock, strength 0..1. */
export function thump(strength: number) {
  if (!ctx) return;
  const c = ctx,
    t = c.currentTime;
  const o = c.createOscillator(),
    g = c.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(120, t);
  o.frequency.exponentialRampToValueAtTime(40, t + 0.18);
  g.gain.setValueAtTime(0.5 * strength, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + 0.3);
  const ns = c.createBufferSource();
  ns.buffer = noiseBuffer(c, 0.3);
  const f = c.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = 900;
  const ng = c.createGain();
  ng.gain.setValueAtTime(0.25 * strength, t);
  ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
  ns.connect(f).connect(ng).connect(master);
  ns.start(t);
}

/** a short burst of filtered noise */
function noiseHit(t: number, len: number, type: BiquadFilterType, f0: number, f1: number, gain: number, q = 0.8) {
  const c = ctx!;
  const ns = c.createBufferSource();
  ns.buffer = noiseBuffer(c, len + 0.1);
  const f = c.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, t);
  f.frequency.exponentialRampToValueAtTime(f1, t + len);
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  ns.connect(f).connect(g).connect(master);
  ns.start(t);
  ns.stop(t + len + 0.05);
}

function tone(t: number, type: OscillatorType, f0: number, f1: number, len: number, gain: number) {
  const c = ctx!;
  const o = c.createOscillator(),
    g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + len);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + len + 0.05);
}

/** A blast, strength 0..1: a deep thud and a long rumble. */
export function boom(strength: number) {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 'sine', 140, 32, 0.7, 0.7 * strength);
  noiseHit(t, 0.12, 'lowpass', 4000, 900, 0.5 * strength);
  noiseHit(t, 1.3, 'lowpass', 700, 60, 0.45 * strength);
}

/** a rocket or shell leaving: a rising whoosh */
export function launch() {
  if (!ctx) return;
  const t = ctx.currentTime;
  noiseHit(t, 0.5, 'bandpass', 500, 2600, 0.35, 1.4);
  tone(t, 'sine', 90, 50, 0.15, 0.25);
}

/** something dropped behind: a mine or oil */
export function drop() {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 'triangle', 220, 90, 0.12, 0.3);
  noiseHit(t, 0.1, 'lowpass', 1200, 300, 0.2);
}

/** a crate picked up: two bright notes */
export function pickup() {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 'square', 660, 660, 0.09, 0.08);
  tone(t + 0.08, 'square', 990, 990, 0.14, 0.08);
}

/** a ram hit or a magnet clonk: metal on metal */
export function clang() {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 'square', 330, 300, 0.35, 0.09);
  tone(t, 'square', 467, 420, 0.3, 0.07);
  noiseHit(t, 0.15, 'highpass', 3000, 1500, 0.2);
}

/** a magnet or ram switching on: a buzzing rise */
export function zap() {
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(t, 'sawtooth', 80, 240, 0.45, 0.12);
}

/** a car slipping on oil: a squeal */
export function squeal() {
  if (!ctx) return;
  const t = ctx.currentTime;
  noiseHit(t, 0.5, 'bandpass', 1800, 1300, 0.25, 6);
}

/** wood or stone giving way */
export function crack(strength: number) {
  if (!ctx) return;
  const t = ctx.currentTime;
  noiseHit(t, 0.18, 'highpass', 2500, 900, 0.3 * strength, 1.2);
  tone(t, 'triangle', 180, 70, 0.16, 0.25 * strength);
}
