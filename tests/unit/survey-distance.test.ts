import { expect, it } from "vitest";
import { Vec3 } from "vec3";
import { Survey, key } from "../../src/minecraft/survey.js";
import { addEmptyColumn, loadedWorld } from "../support/loaded-world.js";

it.each([
  ["iron_ore", 48, "ironSites"],
  ["deepslate_iron_ore", 48, "ironSites"],
  ["furnace", 64, "ironSites"],
  ["blast_furnace", 64, "ironSites"],
  ["wheat", 64, "foodCrops"],
  ["chest", 96, "baseChests"],
  ["barrel", 96, "baseChests"],
] as const)(
  "includes the boundary and diagonal sections for %s",
  (name, radius, method) => {
    const bot = loadedWorld(0);
    bot.entity.position = new Vec3(0, 64, 0);
    bot.canSeeBlock = () => true;
    const survey = new Survey(() => bot, "test");
    const d = Math.floor(radius / Math.SQRT2);
    const edge = new Vec3(radius, 64, 0);
    const diagonal = new Vec3(-d, 64, -d);
    const outside = edge.offset(1, 0, 0);
    const put = (p: Vec3, block: string) => {
      const state = bot.registry.blocksByName[block]?.defaultState;
      if (state === undefined) throw Error("missing state");
      addEmptyColumn(bot, p);
      bot.world.setBlockStateId(p, state);
    };
    for (const p of [edge, diagonal, outside]) {
      put(p, name);
      if (method === "baseChests") put(p.offset(0, 0, 1), "crafting_table");
    }
    expect(survey[method]().map(key)).toEqual([key(diagonal), key(edge)]);
    bot.entity.position = new Vec3(1, 64, 0);
    expect(survey[method]().map(key)).toContain(key(outside));
  },
);

it.each([
  ["iron_ore", 48],
  ["deepslate_iron_ore", 48],
  ["wheat", 64],
] as const)(
  "keeps the actual sight check at the new %s limit",
  (name, radius) => {
    const bot = loadedWorld(0);
    bot.entity.position = new Vec3(0, 64, 0);
    const survey = new Survey(() => bot, "test");
    const find = () =>
      name === "wheat" ? survey.foodCrops() : survey.ironSites();
    for (let x = 16; x <= radius; x += 16)
      addEmptyColumn(bot, new Vec3(x, 64, 0));
    const place = (x: number, y: number, block: string) => {
      const state = bot.registry.blocksByName[block]?.defaultState;
      if (state === undefined) throw Error("missing state");
      bot.world.setBlockStateId(new Vec3(x, y, 0), state);
    };
    place(radius, 64, name);
    expect(find().map(key)).toEqual([String(radius) + ",64,0"]);
    place(6, 64, "stone");
    place(6, 65, "stone");
    expect(find()).toEqual([]);
  },
);

it.each(["iron_ore", "deepslate_iron_ore"])(
  "sees a flush %s side along a tunnel but never through a wall",
  (name) => {
    const bot = loadedWorld(0);
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    const survey = new Survey(() => bot, "test");
    const ore = new Vec3(1, 65, 3);
    const put = (p: Vec3, n: string) => {
      const id = bot.registry.blocksByName[n]?.defaultState;
      if (id === undefined) throw Error();
      bot.world.setBlockStateId(p, id);
    };
    put(ore, name);
    put(ore.offset(0, 0, -1), "stone");
    put(ore.offset(0, 1, 0), "stone");
    const block = bot.blockAt(ore);
    if (!block) throw Error();
    expect(bot.canSeeBlock(block)).toBeFalsy();
    expect(survey.ironSites().map(key)).toContain(key(ore));
    put(ore.offset(-1, 0, -1), "stone");
    expect(survey.ironSites()).toEqual([]);
  },
);

it("recognises an isolated chest only near the specified recovery home", () => {
  const bot = loadedWorld(0);
  bot.entity.position = new Vec3(0, 64, 0);
  const survey = new Survey(() => bot, "test");
  for (const x of [5, 9]) {
    const p = new Vec3(x, 64, 0);
    addEmptyColumn(bot, p);
    const state = bot.registry.blocksByName.chest?.defaultState;
    if (state === undefined) throw Error();
    bot.world.setBlockStateId(p, state);
  }
  expect(survey.baseChests()).toEqual([]);
  expect(survey.baseChests({ x: 0, y: 64, z: 0 })).toEqual([
    { x: 5, y: 64, z: 0 },
  ]);
});
