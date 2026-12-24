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
