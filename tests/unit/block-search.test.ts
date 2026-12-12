import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { describe, expect, it, vi } from "vitest";
import { findBlocksByName } from "../../src/minecraft/block-search.js";
import { observePlayerBody } from "../../src/minecraft/player-body-observation.js";
import { observeWorksite } from "../../src/minecraft/worksite.js";
import { loadedWorld } from "../support/loaded-world.js";

function checkSearch(bot: Bot, search: Parameters<typeof findBlocksByName>[1]) {
  const expected = bot.findBlocks({
    point: search.point ?? bot.entity.position,
    count: search.count,
    maxDistance: search.maxDistance,
    matching: (block) =>
      search.matchesName(block.name) && (search.matchesBlock?.(block) ?? true),
  });
  const actual = findBlocksByName(bot, search);
  expect(actual).toEqual(expected);
  return actual;
}

describe("loaded Java block searches", () => {
  it("keeps Mineflayer's traversal and tie order at section and count boundaries", () => {
    const bot = loadedWorld();
    for (const point of [new Vec3(-0.1, 63.9, 0), new Vec3(15.9, 64, 15.9)]) {
      for (const [maxDistance, count] of [
        [4.5, 8],
        [18, 96],
        [64, 192],
      ] as const) {
        checkSearch(bot, {
          point,
          maxDistance,
          count,
          matchesName: (name) => name === "grass_block" || name === "oak_log",
        });
      }
    }
  });

  it("checks bed properties before applying the limit, even below Y zero", () => {
    const bot = loadedWorld(0);
    const bed = bot.registry.blocksByName.white_bed;
    if (!bed) throw new Error("Missing bed in fixture");
    const point = new Vec3(2, -62, 2);
    const head = point.offset(1, 0, 0);
    bot.world.setBlockStateId(point, bed.minStateId + 1);
    bot.world.setBlockStateId(head, bed.minStateId);
    expect(
      checkSearch(bot, {
        point,
        maxDistance: 130,
        count: 1,
        matchesName: (name) => name.endsWith("_bed"),
        matchesBlock: (block) => block.getProperties().part === "head",
      }),
    ).toEqual([head]);
  });

  it("uses the latest state, including unloaded columns, without building blocks for misses", () => {
    const bot = loadedWorld();
    const search = {
      maxDistance: 18,
      count: 96,
      matchesName: (name: string) => name === "stone",
    };
    const read = vi.spyOn(bot, "blockAt");
    expect(findBlocksByName(bot, search)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
    const stone = bot.registry.blocksByName.stone;
    if (!stone) throw new Error("Missing stone in fixture");
    const p = new Vec3(-1, 64, 7);
    bot.world.setBlockStateId(p, stone.defaultState);
    expect(checkSearch(bot, search)).toEqual([p]);
    bot.world.unloadColumn(-1, 0);
    expect(checkSearch(bot, search)).toEqual([]);
  });

  it("returns the same complete observation and visible resources as the native fallback", () => {
    const bot = loadedWorld();
    const door = bot.registry.blocksByName.oak_door;
    if (!door) throw new Error("Missing door in fixture");
    bot.world.setBlockStateId(new Vec3(7, 64, 4), door.defaultState);
    // Keep the native plugin attached to the real world and hide the
    // chunk layout from the adapter to exercise its compatibility path.
    const native = Object.assign(Object.create(bot) as Bot, {
      game: { ...bot.game, minY: undefined },
    });
    const fallback = vi.spyOn(native, "findBlocks");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      expect(observePlayerBody(bot, undefined)).toEqual(
        observePlayerBody(native, undefined),
      );
      for (const kind of ["log", "stone"] as const) {
        expect(observeWorksite(bot).targets(kind)).toEqual(
          observeWorksite(native).targets(kind),
        );
      }
      expect(fallback).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      fallback.mockRestore();
    }
  });
});
