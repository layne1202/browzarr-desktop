/**
 * Official perceptually uniform cmocean colormaps (Thyng et al., 2016, Oceanography)
 * for oceanography & atmospheric science:
 * thermal, haline, oxy, balance, delta, curl, ice
 */

export type RGB = [number, number, number];

export const CMOCEAN_NAMES = [
  'thermal',
  'haline',
  'oxy',
  'balance',
  'delta',
  'curl',
  'ice',
] as const;

export type CmoceanName = (typeof CMOCEAN_NAMES)[number];

const CMOCEAN_STOPS: Record<CmoceanName, RGB[]> = {
  thermal: [
    [4, 35, 51],
    [23, 51, 122],
    [85, 59, 157],
    [131, 69, 141],
    [175, 81, 117],
    [217, 100, 88],
    [245, 138, 63],
    [251, 189, 57],
    [232, 250, 91],
  ],
  haline: [
    [42, 24, 108],
    [35, 63, 142],
    [25, 103, 142],
    [39, 136, 133],
    [68, 165, 119],
    [112, 193, 98],
    [168, 218, 76],
    [224, 237, 81],
    [253, 238, 153],
  ],
  oxy: [
    [64, 5, 5],
    [114, 13, 12],
    [159, 44, 19],
    [192, 92, 26],
    [212, 148, 39],
    [213, 200, 102],
    [160, 210, 186],
    [95, 180, 206],
    [44, 123, 182],
    [28, 67, 128],
    [22, 31, 70],
  ],
  balance: [
    [24, 28, 67],
    [29, 71, 142],
    [59, 123, 179],
    [136, 177, 205],
    [219, 226, 229],
    [237, 201, 183],
    [211, 125, 101],
    [169, 53, 46],
    [106, 13, 24],
    [60, 9, 18],
  ],
  delta: [
    [17, 32, 64],
    [28, 86, 138],
    [62, 144, 168],
    [150, 200, 196],
    [234, 234, 215],
    [218, 194, 119],
    [167, 135, 53],
    [107, 83, 24],
    [53, 42, 18],
  ],
  curl: [
    [21, 29, 68],
    [29, 78, 110],
    [47, 136, 122],
    [134, 192, 152],
    [234, 228, 194],
    [223, 164, 131],
    [186, 94, 96],
    [125, 34, 72],
    [52, 13, 53],
  ],
  ice: [
    [4, 6, 19],
    [22, 33, 68],
    [45, 71, 123],
    [59, 114, 160],
    [76, 159, 183],
    [125, 198, 204],
    [194, 228, 229],
    [234, 249, 247],
  ],
};

export const CMOCEAN_LABELS: Record<CmoceanName, { zh: string; en: string }> = {
  thermal: { zh: '海温 thermal', en: 'thermal (SST)' },
  haline: { zh: '盐度 haline', en: 'haline (SSS)' },
  oxy: { zh: '溶解氧 oxy', en: 'oxy (DO)' },
  balance: { zh: '距平 balance', en: 'balance (Div)' },
  delta: { zh: '差值 delta', en: 'delta (Div)' },
  curl: { zh: '涡度 curl', en: 'curl (Vort)' },
  ice: { zh: '海冰 ice', en: 'ice (Cryo)' },
};

export function isCmoceanName(name: string): name is CmoceanName {
  return (CMOCEAN_NAMES as readonly string[]).includes(name?.trim().toLowerCase());
}

export function evaluateCmocean(value: number, name: string, reverse = false): RGB {
  const key = name.trim().toLowerCase() as CmoceanName;
  const stops = CMOCEAN_STOPS[key] ?? CMOCEAN_STOPS.thermal;
  const t = Math.max(0, Math.min(1, reverse ? 1 - value : value));
  const pos = t * (stops.length - 1);
  const lo = Math.min(stops.length - 2, Math.floor(pos));
  const hi = lo + 1;
  const f = pos - lo;
  return [
    Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f),
    Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f),
    Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f),
  ];
}

export function getCmoceanGradientCss(name: string): string {
  const key = name.trim().toLowerCase() as CmoceanName;
  const stops = CMOCEAN_STOPS[key];
  if (!stops) return 'linear-gradient(to right, #222, #999)';
  return `linear-gradient(to right, ${stops
    .map((c, idx) => `rgb(${c[0]}, ${c[1]}, ${c[2]}) ${((idx / (stops.length - 1)) * 100).toFixed(1)}%`)
    .join(', ')})`;
}
