// Starfruit Derby — shared pitch geometry, teams, formation and math helpers.
// One clear job: the constants every other module reads, nothing that moves.
export const W = 1280, H = 720;
export const PITCH = { x: 96, y: 84, w: 1088, h: 552 };
export const GOAL_H = 150;

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a, b, t) => a + (b - a) * t;

export const TEAMS = [
  { name: 'Azure Comets', short: 'COM', kit: '#1d7fe0', trim: '#7dd3fc', shorts: '#0b2a4a', skin: ['#f2c79b', '#c68642', '#8d5524', '#ffdbac', '#e0ac69'] },
  { name: 'Crimson Foxes', short: 'FOX', kit: '#d92b3a', trim: '#fdba74', shorts: '#3b0a12', skin: ['#ffdbac', '#8d5524', '#f2c79b', '#c68642', '#e0ac69'] },
];

// Formation in own-half coordinates: x = depth from own goal (0..1), y = lane (0..1).
export const FORMATION = [
  { role: 'GK', x: 0.045, y: 0.50, num: 1 },
  { role: 'DF', x: 0.24, y: 0.28, num: 4 },
  { role: 'DF', x: 0.24, y: 0.72, num: 5 },
  { role: 'MF', x: 0.44, y: 0.50, num: 8 },
  { role: 'FW', x: 0.62, y: 0.50, num: 9 },
];

// Ad boards around the pitch: original sponsors for an original derby.
export const AD_BOARDS = ['STARFRUIT SODA', 'COMET AIR', 'FOX & FERN', 'DERBY DAY', 'ORCHARD BANK'];
