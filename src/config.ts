// What the picture costs on this device. Phones and tablets (a coarse pointer, or a small screen) get the lighter
// settings; `?q=low` or `?q=high` in the address forces one, to compare.

export type QualityName = 'low' | 'high';

export interface Quality {
  name: QualityName;
  /** Highest device pixel ratio the canvas is drawn at. */
  maxPixelRatio: number;
  /** Side of the sun's shadow map in pixels. */
  shadowMap: number;
  /** Grass blades drawn around the camera. */
  grassBlades: number;
  /** Side of the square of grass that follows the camera, in metres. */
  grassSize: number;
  /** Flowers drawn around the camera. */
  flowers: number;
  /** Leaf cards in each tree crown. */
  crownCards: number;
  /** Tilt-shift blur at the top and bottom of the picture. */
  tiltShift: boolean;
  /** Soft glow around lights brighter than white. */
  bloom: boolean;
}

const QUALITIES: Record<QualityName, Quality> = {
  high: {
    name: 'high',
    maxPixelRatio: 2,
    shadowMap: 2048,
    grassBlades: 220_000,
    grassSize: 110,
    flowers: 9000,
    crownCards: 110,
    tiltShift: true,
    bloom: true,
  },
  low: {
    name: 'low',
    maxPixelRatio: 1.25,
    shadowMap: 1024,
    grassBlades: 60_000,
    grassSize: 80,
    flowers: 2500,
    crownCards: 60,
    tiltShift: false,
    bloom: false,
  },
};

function pickQuality(): Quality {
  const forced = new URLSearchParams(location.search).get('q');
  if (forced === 'low' || forced === 'high') return QUALITIES[forced];
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const small = Math.min(screen.width, screen.height) < 600;
  return coarse || small ? QUALITIES.low : QUALITIES.high;
}

export const QUALITY = pickQuality();

export const params = new URLSearchParams(location.search);
