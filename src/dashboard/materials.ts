// Original, deterministic pixel patterns. All cameras share one CPU copy.
// Each 16x16 cell modulates the vertex tint, including the untextured actor cell.
export const materials = String.raw`
const grain = {
  plain: 0,
  grass: 1,
  soil: 2,
  bank: 3,
  leaves: 4,
  bark: 5,
  rings: 6,
  plank: 7,
  stone: 8,
  brick: 9,
  cobble: 10,
  water: 11,
  glass: 12,
  chest: 13,
  sand: 14,
  ore: 15,
  cloth: 16,
  tile: 17,
  ice: 18,
  lamp: 19,
  door: 20,
  furnace: 21,
  birch: 22,
  lava: 23,
};
const patterns = [
  [/leaves|azalea/, grain.leaves],
  [/grass_block|moss_block/, grain.grass],
  [/dirt|mud|farmland|podzol/, grain.soil],
  [/birch_log/, grain.birch],
  [/_log$|_wood$|_stem$/, grain.bark],
  [/water|bubble_column/, grain.water],
  [/glass/, grain.glass],
  [/ice$/, grain.ice],
  [/chest|barrel/, grain.chest],
  [/torch|lantern|glowstone|shroomlight/, grain.lamp],
  [/lava|magma/, grain.lava],
  [/door$/, grain.door],
  [/furnace|smoker/, grain.furnace],
  [/_fence/, grain.bark],
  [
    /oak|spruce|birch|jungle|acacia|cherry|mangrove|bamboo_|planks|crimson_|warped_/,
    grain.plank,
  ],
  [/cobble|gravel/, grain.cobble],
  [/brick|tile/, grain.brick],
  [/_ore$/, grain.ore],
  [/sand|snow/, grain.sand],
  [/wool|carpet/, grain.cloth],
  [/quartz|iron_block|copper|concrete/, grain.tile],
];
function pattern(name) {
  return patterns.find(([p]) => p.test(name))?.[1] ?? grain.stone;
}
let atlas;
function materialPixels() {
  if (atlas) return atlas;
  atlas = new Uint8Array(128 * 64 * 4);
  let seed = 7429;
  const random = () =>
    ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 24) / 255 - 0.5;
  for (const kind of Object.values(grain)) {
    const field = Array.from({ length: 256 }, random);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) {
        const i = ((kind >> 3) * 16 + y) * 128 + (kind % 8) * 16 + x;
        const tiny = field[y * 16 + x],
          coarse = field[(y >> 1) * 16 + (x >> 1)];
        const streak = field[y * 16 + (x >> 2)];
        const edge = !x || !y || x === 15 || y === 15;
        let v = 1,
          r = 1,
          g = 1,
          b = 1;
        switch (kind) {
          case grain.plain:
            break;
          case grain.grass:
            v += 0.21 * tiny + 0.15 * coarse;
            g += 0.06 * streak;
            break;
          case grain.bank:
            if (y < 3 + Math.floor(3 * field[x])) {
              r = 0.9;
              g = 1.46;
              b = 1.06;
            }
            v += 0.27 * tiny + 0.22 * coarse;
            break;
          case grain.soil:
            v += 0.28 * tiny + 0.24 * coarse;
            break;
          case grain.leaves:
            v += 0.44 * coarse + 0.46 * tiny + (tiny < -0.34 ? -0.18 : 0.04);
            g += 0.16 * streak;
            break;
          case grain.birch:
            v = streak < -0.38 ? 0.32 : 1 + tiny * 0.18;
            break;
          case grain.bark:
            v += field[x] * 0.4 + field[(y >> 2) * 16 + x] * 0.23 + tiny * 0.12;
            break;
          case grain.rings: {
            const m = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
            v = m > 6 ? 0.55 : m % 3 < 1 ? 0.81 : 1 + tiny * 0.16;
            break;
          }
          case grain.door:
            if (x === 2 || x === 13 || y === 2 || y === 13) v = 0.69;
            else v += field[x] * 0.15 + tiny * 0.1;
            break;
          case grain.plank:
            v += streak * 0.24 + tiny * 0.11;
            if (y % 4 === 3 || x === ((y >> 2) * 5) % 16) v *= 0.68;
            else if (y % 4 === 0) v += 0.07;
            break;
          case grain.stone:
            v += 0.17 * coarse + 0.12 * tiny + 0.08 * streak;
            break;
          case grain.brick:
            v += 0.15 * coarse + 0.1 * tiny;
            if (y % 8 === 7 || (x + (y >> 3) * 8) % 16 === 0) v *= 0.56;
            else if (y % 8 === 0) v *= 1.13;
            break;
          case grain.cobble:
            v += 0.22 * coarse + 0.14 * tiny;
            if (
              (x + ((y >> 2) % 2) * 2) % 5 === 0 ||
              (y + Math.round(tiny * 1.3) + 8) % 5 === 0
            )
              v *= 0.73;
            break;
          case grain.ice:
          case grain.water:
            v += 0.18 * coarse + 0.16 * streak;
            if (streak > 0.39) {
              r = 1.6;
              g = 1.23;
              b = 1.13;
            }
            break;
          case grain.glass:
            v = edge ? 0.74 : (x + y) % 12 < 2 ? 1.35 : 1;
            break;
          case grain.chest:
            v = edge || y === 5 ? 0.38 : 1 + streak * 0.15;
            if (x > 6 && x < 9 && y > 3 && y < 9) {
              r = 0.8;
              g = 1.1;
              b = 2;
            }
            break;
          case grain.sand:
            v += 0.13 * tiny + 0.08 * coarse;
            break;
          case grain.ore:
            if (coarse < 0.24) {
              r = 1.18;
              g = 0.64;
              b = 0.68;
            }
            v += 0.25 * tiny;
            break;
          case grain.cloth:
            v += 0.14 * tiny + ((x + y) % 2 ? 0.04 : -0.04);
            break;
          case grain.tile:
            v = edge ? 0.85 : 1 + tiny * 0.065;
            break;
          case grain.lamp:
            v = edge ? 0.46 : 1.2 + coarse * 0.52;
            break;
          case grain.furnace:
            v = y > 7 && y < 14 && x > 2 && x < 13 ? 0.19 : 1 + 0.3 * coarse;
            break;
          case grain.lava:
            g += 0.84 * coarse + 0.6 * tiny;
            break;
        }
        atlas.set(
          [r * v, g * v, b * v, 1].map((n) =>
            Math.min(255, Math.max(0, Math.round(n * 128))),
          ),
          i * 4,
        );
      }
  }
  return atlas;
}
`;
