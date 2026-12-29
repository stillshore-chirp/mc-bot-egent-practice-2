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
    fromProperties(
      name: string,
      properties: Record<string, string | boolean>,
      biome: number,
    ): Block;
  }
)(registry);
function defaultState(name: string) {
  const block = registry.blocksByName[name];
  if (!block) throw Error("Unknown fixture block");
  return block.defaultState;
}
const key = (p: Vec3) => p.floored().toString();
function corridor() {
  const changes = new Map<string, number>();
  const set = (
    x: number,
    y: number,
    z: number,
    name: string,
    properties?: Record<string, string | boolean>,
  ) =>
    changes.set(
      key(new Vec3(x, y, z)),
      properties
        ? factory.fromProperties(name, properties, 0).stateId
        : defaultState(name),
    );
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
        p.z !== 0 || p.x < 0 || p.x > 6 || p.y < 64 || p.y > 71
          ? "bedrock"
          : "air";
      const b = factory.fromStateId(
        changes.get(key(p)) ?? defaultState(name),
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
it.each(["iron_block", "oak_planks", "glass", "bamboo_fence"])(
  "does not breach a %s wall even when digging and scaffolding are allowed",
  async (name) => {
    const { set, next } = corridor();
    for (let y = 64; y <= 71; y++) set(3, y, 0, name);
    expect(await next()).toBeUndefined();
  },
);

it("keeps a stone wall connected to a doorway, but still cuts isolated rock", async () => {
  const { set, next } = corridor();
  set(3, 65, 0, "stone");
  for (let z = 1; z < 6; z++) set(3, 65, z, "stone");
  set(3, 65, 6, "oak_door");
  expect(await next()).toBeUndefined();
  set(3, 65, 2, "air");
  expect(await next()).toMatchObject({ kind: "dig", at: new Vec3(3, 65, 0) });
});

it("plans an iron door button only with permission for both halves and the control", async () => {
  const { set, next, policy } = corridor();
  const lower = new Vec3(3, 64, 0);
  const upper = lower.offset(0, 1, 0);
  const button = new Vec3(2, 65, 1);
  for (const p of [lower, upper]) {
    set(p.x, p.y, p.z, "iron_door", {
      facing: "east",
      half: p === lower ? "lower" : "upper",
      hinge: "left",
      open: false,
      powered: false,
    });
  }
  set(3, 66, 0, "bedrock");
  set(button.x, button.y, button.z, "stone_button", {
    face: "wall",
    facing: "west",
    powered: false,
  });
  const controls = [lower, upper, button];
  policy.use = (p) => controls.some((q) => p.equals(q));
  expect(await next()).toMatchObject({
    kind: "gate",
    at: lower,
    from: new Vec3(2, 64, 0),
  });
  for (const denied of controls) {
    policy.use = (p) => !p.equals(denied);
    expect(await next(), `denied use at ${key(denied)}`).toBeUndefined();
  }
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
