// One player's controls for one physics step, whoever is driving (a person or the autopilot).

export interface Controls {
  /** 0..1 */
  throttle: number;
  /** 0..1, brakes and then reverses */
  brake: number;
  /** -1 (left) .. 1 (right) */
  steer: number;
  handbrake: boolean;
  /** pressed this frame: put the car back on the road */
  reset: boolean;
  /** held: use the weapon you carry (it fires on the press) */
  fire: boolean;
}

export const emptyControls = (): Controls => ({ throttle: 0, brake: 0, steer: 0, handbrake: false, reset: false, fire: false });
