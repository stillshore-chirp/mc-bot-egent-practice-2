import type { LocalRcon } from "./local-rcon.js";
import { readScore, SmokeError } from "./server-checks.js";
import type { Crossing } from "./traversal.js";

// Paper 26.3 is_overworld, including biomes newer than the protocol bridge.
// Group, biome, footing, central obstacle, profile.
const matrix = [
  ["snow", "snowy_slopes", "snow_block", "powder_snow", "ridge"],
  ["snow", "snowy_taiga", "snow_block", "sweet_berry_bush", "ridge"],
  ["snow", "frozen_peaks", "packed_ice", "powder_snow", "rise"],
  ["snow", "snowy_plains", "snow_block", "spruce_log", "pass"],
  ["snow", "snowy_beach", "sand", "packed_ice", "ridge"],
  ["snow", "grove", "snow_block", "powder_snow", "pass"],
  ["snow", "ice_spikes", "snow_block", "packed_ice", "rise"],
  ["snow", "frozen_river", "snow_block", "blue_ice", "pass"],
  ["snow", "jagged_peaks", "stone", "powder_snow", "rise"],
  ["high", "windswept_gravelly_hills", "gravel", "stone", "ridge"],
  ["high", "windswept_hills", "grass_block", "andesite", "rise"],
  ["high", "windswept_forest", "stone", "spruce_log", "pass"],
  ["high", "stony_peaks", "calcite", "stone", "rise"],
  ["high", "stony_shore", "gravel", "granite", "pass"],
  ["high", "meadow", "grass_block", "oak_log", "ridge"],
  ["high", "windswept_savanna", "coarse_dirt", "acacia_log", "rise"],
  ["woods", "taiga", "podzol", "sweet_berry_bush", "pass"],
  ["woods", "forest", "grass_block", "oak_log", "ridge"],
  ["woods", "old_growth_spruce_taiga", "podzol", "mossy_cobblestone", "rise"],
  ["woods", "flower_forest", "grass_block", "birch_log", "pass"],
  ["woods", "birch_forest", "grass_block", "birch_log", "ridge"],
  ["woods", "dark_forest", "grass_block", "dark_oak_log", "pass"],
  ["woods", "pale_garden", "pale_moss_block", "pale_oak_log", "ridge"],
  ["woods", "dappled_forest", "grass_block", "poplar_log", "rise"],
  ["woods", "old_growth_pine_taiga", "podzol", "sweet_berry_bush", "ridge"],
  ["woods", "old_growth_birch_forest", "grass_block", "birch_log", "rise"],
  ["woods", "cherry_grove", "grass_block", "cherry_log", "rise"],
  ["lush", "mushroom_fields", "mycelium", "mushroom_stem", "ridge"],
  ["lush", "jungle", "grass_block", "jungle_log", "pass"],
  ["lush", "sparse_jungle", "grass_block", "melon", "ridge"],
  ["lush", "bamboo_jungle", "podzol", "bamboo", "rise"],
  ["lush", "plains", "grass_block", "dirt", "pass"],
  ["lush", "sunflower_plains", "grass_block", "oak_log", "ridge"],
  ["dry", "savanna_plateau", "coarse_dirt", "acacia_log", "rise"],
  ["dry", "savanna", "grass_block", "acacia_log", "pass"],
  ["dry", "badlands", "red_sand", "orange_terracotta", "ridge"],
  ["dry", "desert", "sand", "cactus", "rise"],
  ["dry", "wooded_badlands", "terracotta", "oak_log", "rise"],
  ["dry", "eroded_badlands", "red_sand", "red_terracotta", "pass"],
  ["water", "swamp", "clay", "water", "pass"],
  [
    "water",
    "mangrove_swamp",
    "muddy_mangrove_roots",
    "mangrove_roots",
    "ridge",
  ],
  ["water", "river", "gravel", "water", "ridge"],
  ["water", "beach", "sand", "sandstone", "pass"],
  ["sea", "deep_frozen_ocean", "packed_ice", "blue_ice", "ridge"],
  ["sea", "frozen_ocean", "snow_block", "packed_ice", "pass"],
  ["sea", "deep_cold_ocean", "gravel", "magma_block", "ridge"],
  ["sea", "cold_ocean", "stone", "water", "pass"],
  ["sea", "deep_ocean", "stone", "magma_block", "rise"],
  ["sea", "ocean", "sand", "water", "ridge"],
  ["sea", "deep_lukewarm_ocean", "sandstone", "magma_block", "pass"],
  ["sea", "lukewarm_ocean", "sand", "water", "pass"],
  ["sea", "warm_ocean", "sand", "dead_fire_coral_block", "ridge"],
  ["cave", "dripstone_caves", "dripstone_block", "pointed_dripstone", "pass"],
  ["cave", "lush_caves", "moss_block", "rooted_dirt", "ridge"],
  ["cave", "sulfur_caves", "sulfur", "cinnabar", "rise"],
  ["cave", "deep_dark", "deepslate", "sculk", "pass"],
] as const;
export const courses = matrix.map(
  ([group, name, floor, obstacle, profile], index) => {
    const shift = (index % 3) - 1;
    const side = index % 2 === 0 ? 1 : -1;
    return {
      group,
      name,
      floor,
      obstacle,
      profile,
      side,
      start: { x: 0.5, y: 280, z: 0.5 + shift * 2 },
      end: {
        x: 29.5,
        y: profile === "rise" ? 290 : profile === "ridge" ? 280 : 285,
        z: 0.5 - shift * 2,
      },
      bridgeSide: 0,
    } satisfies Crossing & Record<string, unknown>;
  },
);
export type Course = (typeof courses)[number];

async function verify(r: LocalRcon, checks: string[]) {
  await r.command("scoreboard players set survey fixture 0");
  await r.command(
    `execute ${checks.map((x) => "if " + x).join(" ")} run scoreboard players set survey fixture 1`,
  );
  if ((await readScore(r, "survey", "fixture")) !== 1)
    throw new SmokeError("WORLD_FIXTURE_FAILED");
}
function lane(c: Course, side: number) {
  const z = side * (side === c.side ? 4 : 6);
  return [z - 1, z + 1] as const;
}
export async function buildCourse(r: LocalRcon, c: Course) {
  const fill = async (box: string, block: string) =>
    r.command(`fill ${box} ${block}`);
  await fill("-3 265 -10 34 301 10", "air");
  await r.command(`fillbiome -4 264 -12 35 295 11 minecraft:${c.name}`);
  const checks: string[] = [];
  for (const [x, y] of [
    [0, 280],
    [14, 285],
    [29, c.end.y],
  ] as const)
    checks.push(`biome ${x} ${y} 0 minecraft:${c.name}`);
  // Terraces, sharp lateral drops and a gap. No edits during either leg.
  const step = c.profile === "rise" ? 1 : c.profile === "ridge" ? -1 : 0;
  for (let i = 0; i <= 5; i++) {
    for (const [a, b, h] of [
      [i === 0 ? -2 : i * 2 + 1, i * 2 + 2 - (i === 5 ? 1 : 0), 279 + i],
      [18 + i * 2, i === 5 ? 32 : 19 + i * 2, 284 + i * step],
    ] as const) {
      await fill(`${a} 270 -8 ${b} ${h - 1} 8`, "stone");
      await fill(`${a} ${h} -8 ${b} ${h} 8`, c.floor);
      checks.push(`block ${a} ${h} 0 ${c.floor}`);
    }
  }
  if (c.group === "sea" || c.group === "water") {
    await fill("12 277 -8 17 281 8", "water");
    checks.push("block 16 281 7 water");
  }
  for (const side of [-1, 1]) {
    const [a, b] = lane(c, side);
    await fill(`12 283 ${a} 17 283 ${b}`, "stone");
    await fill(`12 284 ${a} 17 284 ${b}`, c.floor);
    checks.push(`block 14 284 ${a + 1} ${c.floor}`);
  }
  const feature = c.obstacle;
  let y = 285;
  await fill("12 282 -2 17 283 2", "stone");
  await fill(
    "12 284 -2 17 284 2",
    feature === "sweet_berry_bush" ? "dirt" : c.floor,
  );
  if (feature === "powder_snow" || feature === "magma_block") {
    y = 284;
    await fill("12 284 -2 17 284 2", feature);
  } else if (feature === "cactus") {
    for (const x of [12, 13, 14, 15, 16, 17])
      for (const z of x % 2 === 0 ? [-2, 0, 2] : [-1, 1])
        await fill(`${x} 285 ${z} ${x} 287 ${z}`, feature);
  } else if (
    feature === "sweet_berry_bush" ||
    feature === "pointed_dripstone"
  ) {
    await fill(
      "12 285 -2 17 285 2",
      feature === "sweet_berry_bush"
        ? "sweet_berry_bush[age=3]"
        : "pointed_dripstone[vertical_direction=up]",
    );
  } else if (feature === "water") {
    // Recessed channel with a two-block bank.
    y = 282;
    await fill("12 282 -2 17 284 2", "water");
  } else {
    await fill("13 285 -2 14 288 2", feature);
    await fill("16 285 -2 16 287 2", feature);
  }
  checks.push(`block 14 ${y} 0 ${feature}`);
  // Opposing spurs on the approaches require another choice beyond the gap.
  const barrier =
    c.group === "woods" && feature !== "sweet_berry_bush"
      ? feature
      : c.group === "dry"
        ? "terracotta"
        : c.group === "snow"
          ? "packed_ice"
          : "stone";
  for (const [x, h, side] of [
    [6, 282, c.side],
    [23, 285 + 2 * step, -c.side],
  ] as const) {
    await fill(`${x} ${h} 0 ${x} ${h + 2} ${side * 3}`, barrier);
    checks.push(`block ${x} ${h} 0 ${barrier}`);
  }
  if (c.group === "cave") {
    await fill("9 288 -8 19 290 8", "deepslate");
    checks.push("block 12 288 4 deepslate");
  }
  const flowers: Record<string, string> = {
    meadow: "cornflower",
    flower_forest: "allium",
    plains: "short_grass",
    cherry_grove: "pink_petals",
    savanna: "short_grass",
  };
  const plant = flowers[c.name];
  if (plant) {
    await fill("1 280 -5 2 280 5", plant);
    checks.push(`block 1 280 0 ${plant}`);
  }
  if (c.name === "sunflower_plains") {
    await fill("1 280 -5 2 280 5", "short_grass");
    await r.command("setblock 2 280 4 sunflower[half=lower]");
    await r.command("setblock 2 281 4 sunflower[half=upper]");
    checks.push("block 2 281 4 sunflower");
  }
  if (c.group === "woods" || c.group === "lush") {
    // Staggered trunks on both slopes, with different openings per biome.
    const material =
      c.group === "woods"
        ? barrier
        : c.name === "mushroom_fields"
          ? "mushroom_stem"
          : c.name === "bamboo_jungle"
            ? "bamboo"
            : "jungle_log";
    if (c.name !== "plains" && c.name !== "sunflower_plains") {
      for (const [x, h, z] of [
        [4, 281, -4 * c.side],
        [9, 284, -c.side],
        [21, 285 + step, c.side],
        [26, 285 + 4 * step, 3 * c.side],
      ] as const) {
        await fill(`${x} ${h} ${z} ${x} ${h + 3} ${z}`, material);
        checks.push(`block ${x} ${h} ${z} ${material}`);
      }
    }
  }
  await verify(r, checks);
}

export async function closeLane(r: LocalRcon, c: Course, used: number) {
  if (Math.abs(used) !== 1) throw new SmokeError("JOURNEY_INCOMPLETE");
  const [a, b] = lane(c, used),
    [other] = lane(c, -used);
  await r.command(`fill 12 283 ${a} 17 284 ${b} air`);
  await verify(r, [
    `block 14 284 ${a + 1} air`,
    `block 14 284 ${other + 1} ${c.floor}`,
  ]);
}
