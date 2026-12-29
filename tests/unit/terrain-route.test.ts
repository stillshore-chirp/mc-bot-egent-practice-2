import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { NavigationMovements } from "../../src/minecraft/navigation-movements.js";
import {
  firstEdit,
  navigate,
  type TerrainPolicy,
} from "../../src/minecraft/terrain-route.js";

const require = createRequire(import.meta.url);
const registry = (
  require("prismarine-registry") as (v: string) => Bot["registry"]
)("1.21.11");
const factory = (
  require("prismarine-block") as (r: Bot["registry"]) => {
    fromStateId(id: number, biome: number): Block;
  }
)(registry);
const key = (p: Vec3) => p.floored().toString();
function corridor() {
  const changes = new Map<string, string>();
  const set = (x: number, y: number, z: number, name: string) =>
    changes.set(key(new Vec3(x, y, z)), name);
  const bot = Object.assign(new EventEmitter(), {
    registry,
    health: 20,
    game: { minY: 0 },
    clearControlStates: vi.fn(),
    entity: { position: new Vec3(0.5, 64, 0.5), effects: {}, onGround: true },
    entities: {},
    inventory: { items: () => [] },
    blockAt(p: Vec3) {
      const name =
        changes.get(key(p)) ??
        (p.z !== 0 || p.x < 0 || p.x > 6 || p.y < 64 || p.y > 71
          ? "bedrock"
          : "air");
      const b = factory.fromStateId(
        registry.blocksByName[name]?.defaultState ?? 0,
        0,
      );
      b.position = p.floored();
      return b;
    },
  }) as unknown as Bot;
  pathfinder.pathfinder(bot);
  const live = new NavigationMovements(bot);
  bot.pathfinder.setMovements(live);
  const policy: TerrainPolicy = {
    stock: (name) => (name === "cobblestone" ? 3 : 0),
    place: () => true,
    equip: () => true,
    dig: () => true,
  };
  const controller = new AbortController();
  const goal = new pathfinder.goals.GoalBlock(6, 64, 0);
  const next = () => firstEdit(bot, goal, policy, controller.signal, new Set());
  return { set, bot, policy, goal, next, controller, live };
}
it("joins the next step with a placed block even without a prior mining trip", async () => {
  const { set, next, policy, live } = corridor();
  for (let y = 60; y < 64; y++) set(3, y, 0, "air");
  expect(await next()).toMatchObject({
    kind: "place",
    item: "cobblestone",
    at: new Vec3(3, 63, 0),
  });
  expect(live.canDig).toBe(false);
  expect(live.countScaffoldingItems()).toBe(0);
  policy.place = () => false;
  expect(await next()).toBeUndefined();
  policy.place = () => true;
  policy.stock = () => 0;
  expect(await next()).toBeUndefined();
});
it("prices a short detour below cutting a wall and respects digging prohibitions", async () => {
  const { set, next, policy } = corridor();
  set(3, 65, 0, "stone");
  expect(await next()).toMatchObject({ kind: "dig", at: new Vec3(3, 65, 0) });
  policy.dig = () => false;
  expect(await next()).toBeUndefined();
  policy.dig = () => true;
  for (let x = 1; x < 6; x++) for (let y = 64; y < 66; y++) set(x, y, 1, "air");
  expect(await next()).toBeUndefined();
});
it("climbs out by opening a staircase, rechecking each edit before finishing the original trip", async () => {
  const { set, bot, controller, policy } = corridor();
  for (let x = 2; x <= 6; x++)
    for (let y = 64; y < Math.min(69, 62 + x * 2); y++) set(x, y, 0, "stone");
  const goal = new pathfinder.goals.GoalBlock(6, 69, 0);
  const changes: string[] = [];
  const walk = vi.fn(async (leg: pathfinder.goals.Goal) => {
    if (!(leg instanceof pathfinder.goals.GoalBlock)) throw Error();
    bot.entity.position.set(leg.x + 0.5, leg.y, leg.z + 0.5);
  });
  await navigate(
    bot,
    goal,
    controller.signal,
    () => policy,
    walk,
    async (edit) => {
      if (edit.kind === "gate") throw Error("Unexpected gate");
      changes.push(key(edit.at));
      set(
        edit.at.x,
        edit.at.y,
        edit.at.z,
        edit.kind === "dig" ? "air" : edit.item,
      );
    },
  );
  expect(changes.length).toBeGreaterThan(1);
  expect(new Set(changes).size).toBe(changes.length);
  expect(walk).toHaveBeenLastCalledWith(goal);
});
it("does not execute a stale edit after cancellation during the approach", async () => {
  const { set, bot, goal, controller, policy } = corridor();
  set(3, 65, 0, "stone");
  const perform = vi.fn();
  await expect(
    navigate(
      bot,
      goal,
      controller.signal,
      () => policy,
      async () => {
        controller.abort();
      },
      perform,
    ),
  ).rejects.toThrow();
  expect(perform).not.toHaveBeenCalled();
});

it("plans a permitted gate interaction from the adjacent floor without enabling live clicks", async () => {
  const { set, policy, next, live } = corridor();
  const at = new Vec3(3, 64, 0);
  set(3, 64, 0, "spruce_fence_gate");
  policy.use = (p) => p.equals(at);
  expect(await next()).toMatchObject({
    kind: "gate",
    at,
    from: new Vec3(2, 64, 0),
  });
  expect(live.getBlock(at, 0, 0, 0).openable).toBe(false);
  policy.use = () => false;
  expect((await next())?.kind).not.toBe("gate");
  policy.use = () => true;
  for (const name of ["bamboo_fence", "iron_door"]) {
    set(3, 64, 0, name);
    expect((await next())?.kind).not.toBe("gate");
  }
});
