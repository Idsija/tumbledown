// Keeping the game smooth. A meter of how long frames take, and in Auto quality a controller that gives up
// resolution first and grass density second when frames run slow, and takes them back when there's room.

export class FrameMeter {
  /** smoothed frame time, ms */
  ms = 16.7;
  get fps() {
    return 1000 / this.ms;
  }
  tick(dtMs: number) {
    // ignore the odd hitch (a tab switch, a shader compile) so one stall doesn't swing the controller
    const d = Math.min(dtMs, 100);
    this.ms += (d - this.ms) * 0.06;
  }
}

export class AutoScaler {
  /** resolution as a share of the most the quality level allows, and how much grass is drawn */
  scale = 1;
  density = 1;
  private wait = 2.5;
  private goodT = 0;
  /** after backing off from a step up, don't try that again for a while */
  private ceilingT = 0;

  constructor(
    private minScale = 0.55,
    private minDensity = 0.4,
  ) {}

  /** Call once a frame. Returns true when it changed something. */
  update(dt: number, ms: number): boolean {
    this.wait -= dt;
    this.ceilingT = Math.max(0, this.ceilingT - dt);
    if (this.wait > 0) return false;
    // slower than about 52 frames a second: give something up
    if (ms > 19.2) {
      this.goodT = 0;
      this.wait = 1.2;
      if (this.scale > 0.8) this.scale = Math.max(0.8, this.scale - 0.1);
      else if (this.density > this.minDensity) this.density = Math.max(this.minDensity, this.density - 0.2);
      else if (this.scale > this.minScale) this.scale = Math.max(this.minScale, this.scale - 0.08);
      else return false;
      this.ceilingT = 30;
      return true;
    }
    // running at the screen's own rate for a good while: try a little more
    if (ms < 17.6) {
      this.goodT += dt;
      if (this.goodT > 5 && this.ceilingT <= 0) {
        this.goodT = 0;
        this.wait = 2;
        if (this.scale < 0.8) this.scale = Math.min(0.8, this.scale + 0.08);
        else if (this.density < 1) this.density = Math.min(1, this.density + 0.2);
        else if (this.scale < 1) this.scale = Math.min(1, this.scale + 0.1);
        else return false;
        return true;
      }
    } else this.goodT = 0;
    return false;
  }
}
