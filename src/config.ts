// What the picture costs on this device. There are three levels and Auto. Auto starts from a guess (phones and
// small screens light, everything else full) and then trades resolution and grass density for frame rate as it
// goes. The choice is remembered on this device; `?q=low|medium|high|auto` in the address forces one.

export type QualityName = 'low' | 'medium' | 'high';
export type QualityChoice = QualityName | 'auto';

export interface Quality {
  name: QualityName;
  /** Highest device pixel ratio the canvas is drawn at. */
  maxPixelRatio: number;
  /** 4x multisampled edges (costly at high resolution; the tilt-shift hides most jaggies anyway). */
  msaa: boolean;
  /** Side of the sun's shadow map in pixels. */
  shadowMap: number;
  /** How thick the grass grows up close: this many blades over a square of `grassSize` metres. Tiles out of view
   * are skipped and further tiles are thinner, so far fewer are drawn. */
  grassBlades: number;
  /** Side of the square of grass tiles that follows the camera, in metres. */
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
    msaa: false,
    shadowMap: 2048,
    grassBlades: 160_000,
    grassSize: 96,
    flowers: 7000,
    crownCards: 110,
    tiltShift: true,
    bloom: true,
  },
  medium: {
    name: 'medium',
    maxPixelRatio: 1.5,
    msaa: false,
    shadowMap: 2048,
    grassBlades: 100_000,
    grassSize: 90,
    flowers: 4500,
    crownCards: 80,
    tiltShift: true,
    bloom: false,
  },
  low: {
    name: 'low',
    maxPixelRatio: 1.1,
    msaa: false,
    shadowMap: 1024,
    grassBlades: 50_000,
    grassSize: 80,
    flowers: 2200,
    crownCards: 60,
    tiltShift: false,
    bloom: false,
  },
};

const KEY = 'tumbledown.quality';
const CHOICES: QualityChoice[] = ['auto', 'high', 'medium', 'low'];

function readChoice(): QualityChoice {
  const forced = new URLSearchParams(location.search).get('q') as QualityChoice | null;
  if (forced && CHOICES.includes(forced)) return forced;
  try {
    const saved = localStorage.getItem(KEY) as QualityChoice | null;
    if (saved && CHOICES.includes(saved)) return saved;
  } catch {
    /* storage may be blocked; Auto it is */
  }
  return 'auto';
}

export const QUALITY_CHOICE = readChoice();

function pickQuality(): Quality {
  if (QUALITY_CHOICE !== 'auto') return QUALITIES[QUALITY_CHOICE];
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const small = Math.min(screen.width, screen.height) < 600;
  return coarse || small ? QUALITIES.low : QUALITIES.high;
}

export const QUALITY = pickQuality();

/** The next choice in the cycle Auto → High → Medium → Low, saved for next time. */
export function nextQualityChoice(): QualityChoice {
  const next = CHOICES[(CHOICES.indexOf(QUALITY_CHOICE) + 1) % CHOICES.length];
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* not remembered, but still applied through the address */
  }
  return next;
}

export const qualityLabel = (c: QualityChoice) => c[0].toUpperCase() + c.slice(1);

export const params = new URLSearchParams(location.search);
