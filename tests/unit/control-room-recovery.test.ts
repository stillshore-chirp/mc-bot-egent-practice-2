import { avoidContact } from "../../src/control/provision-contact.js";
import { move } from "../../src/control/planning.js";
import { initial } from "../../src/control/outcomes.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { timberStep } from "../../src/control/planning.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("weighs value, duplicate gear, distance, health and a repeated loss before returning", async () => {
  const { world, store, agent } = setup();
  const drops = ["wooden_pickaxe", "iron_pickaxe", "diamond_sword"].map(
    (name, id) => ({
      id,
      distance: 20,
      position: { ...origin, dimension: "overworld" },
      droppedItem: { name, count: 1 },
    }),
  );
  const nearby = {
    ...view,
    perception: { ...view.perception, nearbyDroppedItems: { entities: drops } },
  } as unknown as PlayerBodyObservation;
  let clear = true,
    health = 20;
  const stock: Record<string, number> = {};
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x: 20 },
      health,
      stock,
    }),
    safeApproach: () => clear,
  };
  const record = () => new ControlRoom(store, world, agent).life("死亡", true);
  record();
  const age = () => {
    const state = roomSchema.parse(store.readRoom());
    for (const loss of state.losses) loss.at -= 10000;
    store.writeRoom(state);
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(nearby, () => false);
  expect(next()?.op?.kind).toBe("collect_item");
  age();
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 2 });
  drops.pop();
  clear = false;
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 1 });
  clear = true;
  health = 6;
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 1 });
  health = 20;
  stock.iron_pickaxe = 1;
  expect(next()).toBeUndefined();
  delete stock.iron_pickaxe;
  const room = new ControlRoom(store, w, agent);
  const a = room.provision(nearby, () => false);
  expect(a?.op).toEqual({ kind: "collect_item", entityId: 1 });
  if (!a) throw Error();
  await room.supply(
    a,
    async () => null,
    () => true,
  );
  expect(room.provision(nearby, () => false)).toBeUndefined();
  record();
  age();
  expect(next()?.op).toEqual({ kind: "collect_item", entityId: 1 });
});

it("uses ripe food without destroying its source despite recent danger", () => {
  const { world, store, agent } = setup();
  const w = { ...world, ripeBerries: () => [target] };
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false)?.op,
  ).toEqual({ kind: "use", target: { kind: "block", position: target } });
  expect(
    new ControlRoom(store, w, agent).provision(view, () => true),
  ).toHaveProperty("op.kind", "use");
});

it("targets an observed missing diamond tool beyond 48 blocks after a recent loss even with a risky approach", () => {
  const { world, store, agent } = setup();
  const prior = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock: { diamond_pickaxe: 1 } }),
    },
    { ...agent, status: () => ({ requests: 0 }) } as unknown as typeof agent,
  );
  prior.sample();
  prior.life("死亡", true);
  const s = roomSchema.parse(store.readRoom()),
    loss = s.losses[0];
  if (!loss) throw Error();
  loss.at -= 12000;
  store.writeRoom(s);
  let safe = true,
    tick = 500;
  const drops = [
    {
      id: 71,
      distance: 57,
      position: { ...origin, dimension: "overworld" },
      droppedItem: { name: "diamond_pickaxe", count: 1 },
    },
  ];
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      tick,
      position: { ...origin, x: 57 },
    }),
    safeApproach: () => safe,
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(
      {
        ...view,
        perception: {
          ...view.perception,
          nearbyDroppedItems: { entities: drops },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    )?.op;
  expect(next()).toEqual({ kind: "collect_item", entityId: 71 });
  safe = false;
  expect(next()).toEqual({ kind: "collect_item", entityId: 71 });
  safe = true;
  tick = 14000;
  expect(next()).toEqual({ kind: "collect_item", entityId: 71 });
  tick = 300;
  delete loss.carried;
  store.writeRoom(s);
  expect(next()).toBeUndefined();
  drops.pop();
  expect(next()).toBeUndefined();
});

it.each(["preview", "selection"] as const)(
  "defers a remote recovery trip only during observed healing (%s)",
  (stage) => {
    const { store, world, blocks, agent, state } = setup();
    const s = state(),
      work = { ...origin, x: 18 };
    s.landmarks = { home: { ...origin, y: 96 } };
    s.relay = {
      dimension: "overworld",
      work,
      entry: { ...work, x: 17 },
      chest: { ...work, z: -1 },
      crafting_table: { ...work, z: 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    store.writeRoom(s);
    blocks.set(key(s.relay.chest), "chest");
    blocks.set(key(s.relay.crafting_table), "crafting_table");
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          health: 2,
          food: 18,
          stock: { torch: 12, stone_pickaxe: 1 },
        }),
      },
      agent,
    );
    const next = (healing: boolean) =>
      room.provision(view, () => false, stage, undefined, false, healing);
    expect(next(true)?.retreat).not.toBe(true);
    expect(next(false)).toMatchObject({ retreat: true, bed: work });
  },
);

it.each([
  [6, 15, false],
  [12, 15, true],
  [6, -2, true],
  [6, 5, true],
] as const)(
  "reserves distant garden expansion for recovery (health %i, row %i)",
  (health, x, expand) => {
    const { store, world, blocks, agent, state } = setup();
    const s = state();
    const anchor = { x, y: 69, z: 0 };
    const chest = { ...origin, z: -1 };
    s.landmarks = { home: { ...origin, y: 96 } };
    s.relay = {
      dimension: "overworld",
      work: origin,
      entry: { ...origin, x: -1 },
      chest,
      crafting_table: target,
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    store.writeRoom(s);
    blocks.set(key(chest), "chest");
    blocks.set(key(target), "crafting_table");
    blocks.set(key(anchor), "farmland");
    blocks.set(key({ ...anchor, x: x + 1 }), "water");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    onTestFinished(() => clock.mockRestore());
    let hp: number = health;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          health: hp,
          food: 19,
          stock: { wheat_seeds: 8, torch: 12, stone_pickaxe: 1 },
        }),
      },
      agent,
    );
    const step = room.provision(view, () => false, "selection");
    if (expand)
      expect(step).toMatchObject({
        garden: anchor,
        op: { kind: x > 3 ? "move_to" : "place" },
      });
    else {
      // Already at the work cell with no other local task. Recovery
      // must not require a no-op return to keep the garden pending.
      expect(step).toBeUndefined();
      expect(room.provisionDue).toBe(false);
      clock.mockReturnValue(now + 1000);
      hp = 11;
      expect(room.provisionDue).toBe(false);
      // Resume on recovery even while the ordinary idle timer is pending.
      hp = 12;
      expect(room.provisionDue).toBe(true);
      expect(room.provision(view, () => false, "selection")).toMatchObject({
        garden: anchor,
        op: { kind: "move_to" },
      });
    }
  },
);

it.each([
  "reserve",
  "underground",
  "fed",
  "return",
  "roof",
  "furnace",
  "landing",
  "grounded",
  "irrigation",
  "wet at camp",
  "empty at surface",
  "unripe",
  "unripe after injury",
  "unripe while wounded",
  "unripe with bread below",
  "unripe with wheat",
  "unripe with empty plot",
  "unripe with drop",
  "unripe at threshold",
  "unripe after bread",
  "unripe with margin",
  "unripe under attack",
  "bread",
  "ripe",
  "locked",
  "healthy",
  "unchanged",
  "no reserve",
  "remote",
  "ordinary",
])(
  "prioritizes a recovery meal over preparing tools at the relay (%s)",
  (mode) => {
    const { store, world, blocks, agent, state } = setup();
    const unripe = mode.startsWith("unripe");
    const departure = [
      "unripe at threshold",
      "unripe after bread",
      "unripe with margin",
    ].includes(mode);
    const below = mode === "underground" || mode === "fed";
    const above =
      mode === "return" ||
      mode === "irrigation" ||
      mode === "empty at surface" ||
      unripe;
    const s = state(),
      chest = { ...origin, z: mode === "remote" ? 15 : -1 },
      crop = { ...origin, z: 2, y: below ? 96 : 70 },
      anchor = { ...crop, y: crop.y - 1 };
    s.landmarks = { home: { ...origin, y: 96 } };
    if (mode !== "ordinary")
      s.relay = {
        dimension: "overworld",
        work: origin,
        entry: { ...origin, x: -1 },
        chest,
        crafting_table: target,
        placed: ["chest", "crafting_table"],
        visits: 1,
      };
    if (mode === "locked") s.locks = ["open_window"];
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    const pantry: Record<string, number> = { rotten_flesh: 23 };
    if (mode === "bread" || mode === "unripe with bread below")
      pantry.bread = 2;
    if (mode === "no reserve" || mode === "empty at surface" || unripe)
      delete pantry.rotten_flesh;
    s.storageMemory = [
      {
        position: chest,
        dimension: "overworld",
        stock: pantry,
        space: {},
        at: Date.now(),
      },
    ];
    if (above && s.relay) {
      s.relay.work = { ...origin, y: 34 };
      s.relay.entry = { ...origin, x: -1, y: 34 };
      chest.y = 34;
      s.relay.crafting_table = { ...origin, z: 1, y: 34 };
      blocks.set(key(s.relay.crafting_table), "crafting_table");
    }
    store.writeRoom(s);
    blocks.set(key(chest), "chest");
    blocks.set(key(target), "crafting_table");
    blocks.set(key(crop), "wheat");
    blocks.set(key(anchor), "farmland");
    const stock: Record<string, number> = {
      stick: 5,
      cobblestone: 64,
      oak_planks: 6,
    };
    if (mode === "unchanged") stock.rotten_flesh = 1;
    if (unripe)
      Object.assign(stock, {
        rotten_flesh: 4,
        stone_pickaxe: 2,
        torch: 11,
        wheat_seeds: 7,
      });
    if (departure) stock.wheat = 2;
    if (mode === "unripe with wheat") stock.wheat = 3;
    if (mode === "unripe with empty plot") {
      blocks.set(key({ ...anchor, z: 1 }), "farmland");
      blocks.set(key({ ...anchor, x: 1 }), "water");
    }
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const room = new ControlRoom(
      store,
      {
        ...world,
        baseChests: () => [chest],
        safeApproach: () => true,
        onGround: () => mode !== "landing",
        foodCrops: () => (below ? [] : [crop]),
        cropAge: () => (mode === "ripe" ? 7 : 3),
        context: () => ({
          ...world.context(),
          position:
            mode === "roof"
              ? { ...origin, y: 72 }
              : mode === "furnace"
                ? { x: 1.5, y: 71, z: -0.5 }
                : mode === "landing" || mode === "grounded"
                  ? { ...origin, y: 70.23 }
                  : origin,
          health:
            mode === "unripe while wounded"
              ? 17
              : mode === "healthy" || departure
                ? 20
                : mode === "unripe after injury"
                  ? 10
                  : unripe
                    ? 13
                    : 4,
          food:
            mode === "unripe while wounded"
              ? 16
              : departure
                ? mode === "unripe with margin"
                  ? 16
                  : 14
                : mode === "fed"
                  ? 19
                  : unripe
                    ? 8
                    : 15,
          stock,
        }),
        recipe: survey.recipe.bind(survey),
      },
      agent,
    );
    const action = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          foodSaturation: mode === "unripe after bread" ? 6 : 0,
          inWater: mode === "irrigation" || mode === "wet at camp",
        },
        perception: {
          ...view.perception,
          blocks: [],
          entities: [],
          ...(mode === "unripe under attack"
            ? {
                nearbyHostiles: {
                  entities: [
                    {
                      name: "zombie",
                      distance: 4,
                      health: 20,
                      position: { ...origin, z: 4, dimension: "overworld" },
                    },
                  ],
                },
              }
            : {}),
          ...(mode === "unripe with drop"
            ? {
                nearbyDroppedItems: {
                  entities: [
                    {
                      id: 5,
                      distance: 1,
                      position: { ...origin, z: 1, dimension: "overworld" },
                      droppedItem: { name: "bread", count: 1 },
                    },
                  ],
                },
              }
            : {}),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
      "selection",
      undefined,
      mode === "unchanged",
    );
    if (
      mode === "unripe" ||
      mode === "unripe after injury" ||
      mode === "unripe while wounded" ||
      mode === "unripe at threshold"
    ) {
      expect(action).toBeUndefined();
      expect(room.decisions[0]?.reason).toContain("小麦の生育");
      expect(room.awaitingHarvest).toBe(true);
      vi.useFakeTimers();
      try {
        vi.advanceTimersByTime(5001);
        expect(room.awaitingHarvest).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    } else if (departure) {
      expect(room.awaitingHarvest).toBe(false);
      expect(action?.op).toBeDefined();
    } else if (mode === "unripe under attack") {
      expect(room.awaitingHarvest).toBe(false);
      expect(room.decisions[0]?.reason).not.toContain("小麦の生育");
    } else if (mode === "unripe with empty plot")
      expect(action?.op).toMatchObject({
        kind: "place",
        item: "wheat_seeds",
        position: { ...crop, z: 1 },
      });
    else if (mode === "unripe with drop")
      expect(action?.op).toMatchObject({ kind: "collect_item", entityId: 5 });
    else if (mode === "unripe with bread below")
      expect(action).toMatchObject({
        take: { item: "bread" },
        op: { kind: "move_to", position: { y: 34 } },
      });
    else if (mode === "unripe with wheat")
      expect(action?.op).toMatchObject({ kind: "craft", item: "bread" });
    else if (mode === "roof" || mode === "furnace")
      expect(action).toMatchObject({
        op: {
          kind: "move_to",
          position: { x: 0.5, y: 70, z: 0.5 },
          range: 0.45,
        },
        take: { item: "rotten_flesh", count: 1 },
      });
    else if (mode === "return" || mode === "irrigation")
      expect(action).toMatchObject({
        op: {
          kind: "move_to",
          position: { x: 0.5, y: 34, z: 0.5 },
          range: 0.45,
        },
        take: { item: "rotten_flesh", count: 1 },
      });
    else if (mode === "landing") expect(action).toBeUndefined();
    else if (mode === "fed") expect(action?.op?.kind).toBe("craft");
    else if (mode === "bread")
      expect(action).toMatchObject({ take: { item: "bread" } });
    else if (mode === "ripe")
      expect(action?.op).toMatchObject({ kind: "dig", position: crop });
    else if (
      mode === "reserve" ||
      mode === "grounded" ||
      mode === "ordinary" ||
      mode === "underground"
    )
      expect(action).toMatchObject({
        take: { item: "rotten_flesh", count: 1 },
        op: { kind: "open_window" },
      });
    else {
      expect(action).not.toMatchObject({ take: { item: "rotten_flesh" } });
      if (mode !== "healthy") expect(action?.op?.kind).not.toBe("craft");
    }
  },
);

it.each([
  "near",
  "ordinary",
  "bake",
  "remote",
  "empty",
  "danger",
  "danger ordinary",
  "danger empty",
  "closed",
  "locked",
  "blocked",
  "stable",
  "no relay",
])("checks accessible stores before waiting at immature wheat (%s)", (mode) => {
  const { store, world, blocks, agent, state } = setup();
  const s = state();
  const crop = { ...origin, z: 2 };
  const anchor = { ...crop, y: crop.y - 1 };
  const box = { ...origin, x: mode === "remote" ? 30 : 10 };
  const work = { ...origin, y: 34 };
  const chest = { ...work, z: -1 };
  s.landmarks = { home: { ...origin, y: 96 } };
  if (mode !== "no relay")
    s.relay = {
      dimension: "overworld",
      work,
      entry: { ...work, x: -1 },
      chest,
      crafting_table: { ...work, z: 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  s.storageMemory = [
    {
      position: box,
      dimension: "overworld",
      stock: mode.endsWith("empty")
        ? {}
        : {
            rotten_flesh: 6,
            ...(mode.endsWith("ordinary") ? { bread: 1 } : {}),
          },
      space: {},
      at: Date.now() - 7200000,
    },
  ];
  if (mode === "locked") s.locks = ["use"];
  if (mode === "closed") s.locks = ["open_window"];
  store.writeRoom(s);
  for (const p of [chest, box]) blocks.set(key(p), "chest");
  blocks.set(key(target), "crafting_table");
  blocks.set(key(anchor), "farmland");
  blocks.set(key(crop), "wheat");
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const room = new ControlRoom(
    store,
    {
      ...world,
      baseChests: () => [box],
      safeApproach: () => mode !== "blocked",
      foodCrops: () => [crop],
      cropAge: () => 3,
      context: () => ({
        ...world.context(),
        position: origin,
        health: mode === "stable" ? 18 : 3,
        food: 0,
        stock: { wheat: mode === "bake" ? 3 : 2, wheat_seeds: 6 },
      }),
      recipe: survey.recipe.bind(survey),
    },
    agent,
  );
  const action = room.provision(
    {
      ...view,
      perception: {
        ...view.perception,
        blocks: [],
        entities: [],
        ...(mode.startsWith("danger")
          ? {
              nearbyHostiles: {
                entities: [
                  {
                    name: "zombie",
                    distance: 4,
                    health: 20,
                    position: { ...origin, z: 4, dimension: "overworld" },
                  },
                ],
              },
            }
          : {}),
      },
    } as unknown as PlayerBodyObservation,
    () => false,
    "selection",
  );
  if (mode.startsWith("danger")) expect(room.awaitingHarvest).toBe(false);
  if (mode === "empty" || mode === "danger empty" || mode === "danger") {
    expect(action).toBeUndefined();
    expect(room.decisions[0]?.reason).toContain("食料を再確認");
  }
  if (mode === "near" || mode === "no relay")
    expect(action).toMatchObject({
      op: { kind: "move_to" },
      storage: { position: box },
      take: { item: "rotten_flesh", count: 1 },
    });
  else if (mode.endsWith("ordinary")) expect(action?.take?.item).toBe("bread");
  else if (mode === "bake")
    expect(action?.op).toMatchObject({ kind: "craft", item: "bread" });
  else expect(action?.take?.item).not.toBe("rotten_flesh");
});

it("prefers recovery to more starter tools after a severe hit", () => {
  const { store, world, agent, blocks } = setup();
  const reg = minecraftData("1.21.11");
  const survey = new Survey(
    () => ({ registry: reg }) as unknown as Bot,
    "test",
  );
  const stock = { oak_planks: 8, stick: 5 };
  let health = 7;
  const w = {
    ...world,
    safeApproach: () => true,
    context: () => ({ ...world.context(), stock, health, food: 17 }),
    recipe: survey.recipe.bind(survey),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(
      { ...view, perception: { ...view.perception, blocks: [], entities: [] } },
      () => false,
    );
  blocks.set(key(target), "crafting_table");
  expect(next()?.op?.kind).toBe("craft");
  store.writeRoom(
    roomSchema.parse({ landmarks: { home: { ...origin, x: 20 } } }),
  );
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 20.5 } });
  health = 20;
  expect(next()?.op).toMatchObject({ kind: "craft" });
});

it.each([
  "shift",
  "still",
  "hops",
  "gap",
  "water",
  "protected",
  "far",
  "gone",
  "alternate",
  "second miss",
  "other",
] as const)(
  "reevaluates a missed grain only on a newly reachable bank (%s)",
  async (mode) => {
    const { store, world, agent, blocks, state } = setup();
    const dimension = "overworld",
      s = state();
    const anchor = { x: 2, y: 69, z: 2 };
    s.garden = {
      dimension,
      anchor,
      plots: [2, 3, 4, 5].map((x) => ({ ...anchor, x })),
    };
    if (mode === "protected")
      s.zones = [
        {
          id: 1,
          dimension,
          kind: "protect",
          a: { ...origin, x: 4 },
          b: { ...origin, x: 4 },
        },
      ];
    store.writeRoom(s);
    for (let x = 1; x <= 5; x++)
      blocks.set(key({ x, y: 69, z: 0 }), "grass_block");
    blocks.set(key(anchor), "farmland");
    blocks.set(key({ ...anchor, y: 70 }), "wheat");
    const room = new ControlRoom(
      store,
      {
        ...world,
        foodCrops: () => [{ ...anchor, y: 70 }],
        cropAge: () => 0,
        context: () => ({
          ...world.context(),
          position: { ...origin, x: 1.5, z: 0.5 },
          health: 13,
          food: 16,
          stock: { wheat: 2, stone_pickaxe: 1, torch: 8 },
        }),
      },
      agent,
    );
    const plan = (x: number | undefined, id = 41, y = 70, name = "wheat") => {
      const observed = {
        ...view,
        perception: {
          ...view.perception,
          nearbyDroppedItems: {
            entities:
              x === undefined
                ? []
                : [
                    {
                      id,
                      position: { dimension, x, y, z: 0.5 },
                      distance: Math.abs(x - 1.5),
                      droppedItem: { name, count: 1 },
                    },
                  ],
          },
        },
      } as unknown as PlayerBodyObservation;
      return room.provision(observed, () => false);
    };
    const first = plan(2.5);
    if (first?.op?.kind !== "collect_item") throw Error("missing wheat");
    await room.supply(
      first,
      async () => null,
      () => true,
    );
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 750);
    try {
      if (mode === "gap") blocks.delete(key({ ...origin, x: 4, y: 69 }));
      if (mode === "water") blocks.set(key({ ...origin, x: 4 }), "water");
      const next = plan(
        mode === "gone"
          ? undefined
          : mode === "still"
            ? 2.8
            : mode === "far"
              ? 10.5
              : 4.5,
        mode === "alternate" ? 42 : 41,
        mode === "hops" ? 70.2 : 70,
        mode === "other" ? "hay_block" : "wheat",
      );
      if (mode === "shift" || mode === "second miss" || mode === "alternate") {
        expect(next?.op).toEqual({
          kind: "collect_item",
          entityId: mode === "alternate" ? 42 : 41,
        });
        if (next && mode === "second miss") {
          await room.supply(
            next,
            async () => null,
            () => true,
          );
          clock.mockReturnValue(Date.now() + 750);
          expect(plan(3.5)?.op?.kind).not.toBe("collect_item");
        }
      } else expect(next?.op?.kind).not.toBe("collect_item");
    } finally {
      clock.mockRestore();
    }
  },
);

it.each([
  "lost",
  "local",
  "air",
  "ordinary",
  "unknown",
  "stone",
  "full",
  "stored",
  "one seed",
  "wounded",
  "protected",
  "isolated",
  "repair",
  "use locked",
  "no water",
] as const)(
  "replaces lost expedition rows only next to live crops (%s)",
  (mode) => {
    const { store, world, agent, blocks, state } = setup();
    const s = state(),
      dimension = "overworld";
    const anchor = { x: 0, y: 69, z: 2 },
      soil = { ...anchor, x: -1, z: mode === "isolated" ? 0 : 2 },
      work = { x: 0, y: 34, z: 0 };
    s.landmarks = { home: { ...origin, y: 94 } };
    s.relay = {
      dimension,
      work,
      entry: { ...work, x: -1 },
      chest: { ...work, z: -1 },
      crafting_table: { ...work, z: 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    s.expedition = {
      started: Date.now(),
      initial: 8,
      made: 0,
      used: 0,
      withdrawn: 0,
      uncertain: 0,
      deposited: 0,
      returned: 0,
      frequent: mode !== "ordinary",
    };
    s.garden = {
      anchor,
      dimension,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, x: 2, z })),
    };
    if (mode === "protected")
      s.zones = [{ dimension, id: 1, kind: "protect", a: soil, b: soil }];
    if (mode === "repair")
      s.repairs = [
        {
          dimension,
          position: { ...soil, x: -3 },
          item: "cobblestone",
          evidence: "blast",
          at: Date.now(),
        },
      ];
    if (mode === "use locked") s.locks = ["use"];
    store.writeRoom(s);
    if (mode !== "air" && mode !== "no water") blocks.set(key(anchor), "water");
    if (mode === "air") blocks.set(key({ ...anchor, x: 1 }), "water");
    const old = { ...anchor, x: 2, z: 0 };
    if (mode === "stone") blocks.set(key(old), "stone");
    const crops = [
      { ...anchor, x: -2 },
      { ...anchor, x: -2, z: 3 },
      { ...anchor, x: -1, z: 3 },
    ];
    if (mode === "full") crops.push({ ...anchor, x: -2, z: 1 });
    for (const p of crops) {
      blocks.set(key(p), "farmland");
      blocks.set(key({ ...p, y: 70 }), "wheat");
    }
    blocks.set(key(soil), "grass_block");
    const room = new ControlRoom(
      store,
      {
        ...world,
        block: (p) =>
          mode === "unknown" && key(p) === key(old) ? null : world.block(p),
        foodCrops: () => crops.map((p) => ({ ...p, y: 70 })),
        cropAge: () => 2,
        context: () => ({
          ...world.context(),
          position: { ...origin, x: -0.5, z: 1.5 },
          health: mode === "wounded" ? 10 : mode === "local" ? 12 : 20,
          food: 15,
          stock: {
            wheat: mode === "stored" ? 1 : 0,
            wheat_seeds: mode === "one seed" ? 1 : 7,
            stone_hoe: 1,
            stone_pickaxe: 1,
            torch: 8,
          },
        }),
      },
      agent,
    );
    const step = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          foodSaturation: 0,
          equipment: { hand: { name: "stone_hoe" } },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    if (mode === "lost" || mode === "local" || mode === "air")
      expect(step?.op).toMatchObject({
        kind: "use",
        target: { kind: "block", position: soil },
      });
    else expect(step ?? {}).not.toHaveProperty("garden");
  },
);

it.each([
  "upper",
  "camp",
  "partial",
  "two wheat",
  "enough",
  "healing",
  "bread",
  "reserve",
  "remote",
  "locked",
  "protected",
  "no hoe",
  "no stock",
  "attack",
  "one left",
  "short stock",
  "light wound",
  "fed",
] as const)("packs seeds in reach only on a needed food trip (%s)", (mode) => {
  const { store, world, blocks, state, agent } = setup();
  const s = state(),
    dimension = "overworld",
    chest = { ...origin, z: -1 },
    anchor = { ...origin, y: 95 };
  const position =
    mode === "camp"
      ? chest
      : { ...chest, y: 71, z: mode === "remote" ? -15 : -1 };
  s.landmarks = { home: { ...origin, y: 96 } };
  s.relay = {
    dimension,
    work: origin,
    entry: { ...origin, x: -1 },
    chest,
    crafting_table: target,
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  s.garden = {
    dimension,
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  if (mode !== "camp") s.extraChests = [{ dimension, position, anchor: chest }];
  const stock: Record<string, number> = {
    wheat_seeds: mode === "one left" ? 1 : mode === "short stock" ? 2 : 10,
  };
  if (mode === "bread") stock.bread = 3;
  if (mode === "reserve") stock.rotten_flesh = 3;
  if (mode !== "no stock")
    s.storageMemory = [
      { position, dimension, stock, space: {}, at: Date.now() },
    ];
  if (mode === "locked") s.locks = ["open_window"];
  if (mode === "protected")
    s.zones = [{ dimension, id: 1, kind: "protect", a: position, b: position }];
  store.writeRoom(s);
  blocks.set(key(chest), "chest");
  blocks.set(key(position), "chest");
  blocks.set(key(target), "crafting_table");
  const bag: Record<string, number> = {
    wheat_seeds: mode === "partial" ? 1 : mode === "enough" ? 4 : 0,
  };
  if (mode === "two wheat") bag.wheat = 2;
  if (mode !== "no hoe") bag.stone_hoe = 1;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        health: ["light wound", "fed", "short stock"].includes(mode) ? 17 : 10,
        food: mode === "healing" || mode === "fed" ? 18 : 16,
        stock: bag,
      }),
    },
    agent,
  );
  const step = room.provision(
    mode === "attack"
      ? ({
          ...view,
          perception: {
            ...view.perception,
            nearbyHostiles: {
              entities: [{ distance: 3, health: 20, position: target }],
            },
          },
        } as unknown as PlayerBodyObservation)
      : view,
    () => false,
  );
  if (
    mode === "camp" ||
    mode === "upper" ||
    mode === "light wound" ||
    mode === "short stock" ||
    mode === "partial" ||
    mode === "two wheat"
  )
    expect(step).toMatchObject({
      op: { kind: "open_window" },
      take: {
        item: "wheat_seeds",
        count:
          mode === "partial"
            ? 3
            : mode === "two wheat" || mode === "short stock"
              ? 2
              : 4,
      },
    });
  else if (mode === "bread" || mode === "reserve")
    expect(step?.take?.item).toBe(mode === "bread" ? "bread" : "rotten_flesh");
  else expect(step?.take?.item).not.toBe("wheat_seeds");
});

it.each([
  "lost",
  "injured",
  "water",
  "two plants",
  "partial",
  "dry",
  "one cell",
  "disjoint",
  "protected",
  "no seeds",
  "unknown",
  "locked",
  "blocked",
  "full",
] as const)(
  "restarts a destroyed wheat patch only on a verified bank (%s)",
  (mode) => {
    const { store, world, agent, blocks, state } = setup();
    const s = state(),
      dimension = "overworld";
    const anchor = { x: 0, y: 69, z: 2 },
      plots = [0, 1, 2, 3].map((z) => ({ ...anchor, x: 2, z }));
    s.landmarks = { home: { ...origin, y: 94 } };
    s.garden = { anchor, dimension, plots };
    const first = { ...anchor, x: 2, z: 0 };
    const soil = { ...anchor, x: mode === "water" ? -4 : -2 };
    if (mode === "protected")
      s.zones = [{ dimension, id: 1, kind: "protect", a: soil, b: soil }];
    if (mode === "locked") s.locks = ["use"];
    store.writeRoom(s);
    if (mode !== "dry") blocks.set(key(anchor), "water");
    if (mode === "partial") blocks.set(key(first), "stone");
    if (mode === "blocked") blocks.set(key({ ...soil, y: 70 }), "stone");
    const crops: Point[] = [];
    for (const z of mode === "one cell"
      ? [2]
      : mode === "disjoint"
        ? [2, 0, 4]
        : [2, 1, 3]) {
      const p = { ...soil, z };
      if (mode === "full" || (mode === "two plants" && z !== 2)) {
        blocks.set(key(p), "farmland");
        const plant = { ...p, y: 70 };
        blocks.set(key(plant), "wheat");
        crops.push(plant);
      } else blocks.set(key(p), "dirt");
    }
    const room = new ControlRoom(
      store,
      {
        ...world,
        block: (p) =>
          mode === "unknown" && key(p) === key(first) ? null : world.block(p),
        foodCrops: () => crops,
        cropAge: () => 3,
        context: () => ({
          ...world.context(),
          position:
            mode === "water"
              ? { x: 0.5, y: 68, z: 2.5 }
              : { ...origin, x: -1.5, z: 2.5 },
          health: mode === "injured" ? 10 : 19,
          food: 14,
          stock: { stone_hoe: 1, wheat_seeds: mode === "no seeds" ? 1 : 4 },
        }),
      },
      agent,
    );
    const step = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inWater: mode === "water",
          equipment: { hand: { name: "stone_hoe" } },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    if (mode === "lost" || mode === "injured" || mode === "two plants")
      expect(step?.op).toMatchObject({
        kind: "use",
        target: { position: soil },
      });
    else if (mode === "water")
      expect(step).toMatchObject({ garden: soil, op: { kind: "move_to" } });
    else expect(step ?? {}).not.toHaveProperty("garden");
  },
);

it.each([
  "short",
  "trampled",
  "dirt",
  "tools",
  "stored",
  "growing",
  "protected",
  "locked",
  "dry",
  "no hoe",
  "no seeds",
  "paved",
  "repair",
  "blocked",
  "distant",
] as const)("only tills local soil to make up a first loaf (%s)", (mode) => {
  const { store, world, agent, blocks, state } = setup();
  const s = state(),
    dimension = "overworld";
  const anchor = { x: 0, y: 69, z: 2 },
    crop = { ...anchor, y: 70 },
    soil = { ...anchor, x: -1 },
    work = { x: 0, y: 34, z: 0 };
  s.landmarks = { home: { ...origin, y: 94 } };
  s.garden = {
    anchor,
    dimension,
    plots: [3, 4, 5, 6].map((z) => ({ ...anchor, z })),
  };
  s.relay = {
    dimension,
    work,
    entry: { ...work, x: -1 },
    chest: { ...work, z: -1 },
    crafting_table: { ...work, z: 1 },
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  if (mode === "protected")
    s.zones = [{ dimension, id: 1, kind: "protect", a: soil, b: soil }];
  if (mode === "locked") s.locks = ["use"];
  if (mode === "repair")
    s.repairs = [
      {
        dimension,
        position: { ...soil, x: -2 },
        item: "cobblestone",
        evidence: "blast",
        at: Date.now(),
      },
    ];
  store.writeRoom(s);
  blocks.set(key(anchor), mode === "trampled" ? "dirt" : "farmland");
  if (mode !== "trampled") blocks.set(key(crop), "wheat");
  if (mode !== "dry") blocks.set(key({ ...anchor, x: 1 }), "water");
  blocks.set(
    key(soil),
    mode === "dirt" ? "dirt" : mode === "paved" ? "dirt_path" : "grass_block",
  );
  if (mode === "blocked") blocks.set(key({ ...soil, y: 70 }), "crafting_table");
  const crops = mode === "trampled" ? [] : [crop];
  if (mode === "growing")
    for (const z of [1, 3]) {
      blocks.set(key({ ...anchor, z }), "farmland");
      blocks.set(key({ ...crop, z }), "wheat");
      crops.push({ ...crop, z });
    }
  const w = {
    ...world,
    foodCrops: () => crops,
    cropAge: () => 2,
    context: () => ({
      ...world.context(),
      position: mode === "distant" ? work : { ...origin, x: -0.5, z: 1.5 },
      health: 13,
      food: 14,
      stock: {
        wheat: mode === "stored" ? 2 : 0,
        wheat_seeds: mode === "no seeds" ? 1 : 10,
        stone_hoe: mode === "no hoe" ? 0 : 1,
        stone_pickaxe: 1,
        torch: 8,
      },
    }),
  };
  const room = new ControlRoom(store, w, agent);
  const action = room.provision(
    mode === "tools"
      ? view
      : ({
          ...view,
          self: { ...view.self, equipment: { hand: { name: "stone_hoe" } } },
        } as unknown as PlayerBodyObservation),
    () => false,
  );
  if (mode === "tools")
    expect(action?.op).toMatchObject({ kind: "equip", item: "stone_hoe" });
  else if (mode === "short" || mode === "trampled" || mode === "dirt")
    expect(action?.op).toMatchObject({
      kind: "use",
      target: { kind: "block", position: soil },
    });
  else expect(action ?? {}).not.toHaveProperty("garden");
});

it.each([
  "screened",
  "on plot",
  "other row",
  "hidden locked",
  "lost",
  "flooded",
  "crater",
  "erased",
  "submerged",
  "partial",
  "protected",
  "reserved",
  "occupied",
  "locked",
  "dry",
  "no seed",
  "remote",
  "threat",
  "valid",
] as const)("checks surviving farmland after a washout (%s)", (mode) => {
  const { store, world, agent, blocks, state } = setup();
  const s = state(),
    dimension = "overworld";
  const anchor = { x: 0, y: 69, z: 2 },
    plant = { ...anchor, y: 70 },
    work = { x: 0, y: 34, z: 0 };
  s.landmarks = { home: { ...origin, y: 94 } };
  s.garden = {
    anchor,
    dimension,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, x: 2, z })),
  };
  s.relay = {
    dimension,
    work,
    entry: { ...work, x: -1 },
    chest: { ...work, z: -1 },
    crafting_table: { ...work, z: 1 },
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  if (mode === "locked" || mode === "hidden locked") s.locks = ["place"];
  if (mode === "protected" || mode === "reserved")
    s.zones = [
      {
        dimension,
        id: 1,
        kind: "protect",
        a: mode === "protected" ? anchor : plant,
        b: mode === "protected" ? anchor : plant,
      },
    ];
  store.writeRoom(s);
  const damaged = ["flooded", "crater", "erased", "submerged"].includes(mode);
  blocks.set(
    key(anchor),
    damaged ? (mode === "crater" ? "air" : "water") : "farmland",
  );
  if (damaged)
    blocks.set(
      key({ ...anchor, x: -1 }),
      mode === "erased" ? "dirt" : "farmland",
    );
  if (mode === "submerged") blocks.set(key({ ...plant, x: -1 }), "water");
  if (mode !== "dry") blocks.set(key({ ...anchor, x: 1 }), "water");
  if (mode === "occupied") blocks.set(key(plant), "wheat");
  if (mode === "valid" || mode === "partial") {
    blocks.set(key({ ...anchor, x: 2 }), "farmland");
    if (mode === "partial") blocks.set(key({ ...plant, x: 2 }), "wheat");
  }
  const hidden = ["screened", "on plot", "other row", "hidden locked"].includes(
    mode,
  );
  if (mode === "other row") blocks.set(key({ ...anchor, z: 3 }), "farmland");
  if (hidden) {
    blocks.set(key({ ...plant, z: 1 }), "cobblestone");
    blocks.set(key({ ...anchor, x: -1 }), "dirt");
    blocks.set(key({ ...plant, x: -1 }), "air");
    blocks.set(key({ ...plant, x: -1, y: 71 }), "air");
  }
  const room = new ControlRoom(
    store,
    {
      ...world,
      foodCrops: () => [],
      visibleFloor: (p) => !hidden || p.z === 3,
      context: () => ({
        ...world.context(),
        position:
          mode === "on plot" || mode === "other row"
            ? plant
            : mode === "remote"
              ? work
              : { ...origin, x: 0.5, z: 0.5 },
        health: 13,
        food: 16,
        stock: {
          stone_hoe: damaged ? 1 : 0,
          stone_pickaxe: 1,
          torch: 8,
          wheat_seeds: mode === "no seed" ? 0 : 11,
        },
      }),
    },
    agent,
  );
  const observation =
    mode === "threat"
      ? ({
          ...view,
          perception: {
            ...view.perception,
            nearbyHostiles: {
              entities: [
                {
                  name: "zombie",
                  distance: 4,
                  health: 20,
                  position: { ...origin, z: 4, dimension },
                },
              ],
            },
          },
        } as unknown as PlayerBodyObservation)
      : view;
  const action = room.provision(observation, () => false);
  if (mode === "screened") {
    expect(action).toMatchObject({
      garden: anchor,
      op: {
        kind: "move_to",
        position: { x: -0.5, y: 70, z: 2.5 },
        range: 0.65,
      },
    });
    return;
  }
  if (mode === "other row") {
    expect(action?.op).toMatchObject({
      kind: "place",
      item: "wheat_seeds",
      position: { ...plant, z: 3 },
    });
    return;
  }
  if (hidden) expect(action ?? {}).not.toHaveProperty("garden");
  if (
    mode === "flooded" ||
    mode === "crater" ||
    mode === "lost" ||
    mode === "partial" ||
    mode === "valid"
  ) {
    expect(action?.op).toMatchObject({
      kind: "place",
      item: "wheat_seeds",
      position: damaged
        ? { ...plant, x: -1 }
        : mode === "valid"
          ? { ...plant, x: 2 }
          : plant,
    });
  } else if (damaged) expect(action ?? {}).not.toHaveProperty("garden");
  else
    expect(action?.op).not.toMatchObject({
      kind: "place",
      item: "wheat_seeds",
    });
});

it.each([
  "soon",
  "early",
  "threat",
  "bread",
  "water",
  "hunger",
  "alternative",
  "reserve",
  "reserve unsafe",
  "reserve too far",
  "reserve lost",
  "reserve lost low",
  "reserve lost low nearby",
  "reserve lost low nearby unsafe",
  "reserve lost hurt",
  "reserve lost hurt unsafe",
  "reserve lost hurt fed",
  "reserve lost fed",
  "reserve lost low bread",
  "reserve lost unsafe",
  "reserve lost seeds",
  "reserve lost unknown",
  "early detour",
  "healthy detour",
  "healthy unsafe",
  "reserve expired",
  "reserve in water",
  "reserve ordinary",
  "no route",
  "protected soil",
])("replans the last field approach after contact (%s)", async (mode) => {
  const { store, world, agent, state, blocks } = setup();
  const start = Date.now(),
    clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => clock.mockRestore());
  const s = state(),
    dimension = "overworld";
  const work = { x: 0, y: 26, z: 0 },
    chest = { ...work, z: 1 },
    table = { ...work, z: -1 };
  const anchor = { x: 22, y: 62, z: 12 };
  s.landmarks = { home: { x: -29, y: 86, z: 0 } };
  s.experience = initial("overworld", 1);
  s.experience.depart = 1;
  s.experience.descended = true;
  s.relay = {
    dimension,
    work,
    entry: { ...work, x: -1 },
    chest,
    crafting_table: table,
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  s.garden = {
    dimension,
    anchor,
    plots: [0, 1, 2, 3].map((n) => ({ ...anchor, z: 12 + n })),
  };
  if (mode === "bread")
    s.storageMemory = [
      { position: chest, dimension, stock: { bread: 2 }, space: {}, at: start },
    ];
  const supplies = mode.startsWith("reserve");
  const lost = mode.startsWith("reserve lost");
  const low = mode.startsWith("reserve lost low");
  const hurt = mode.startsWith("reserve lost hurt");
  const pantry = {
    x: mode.includes("nearby")
      ? 20
      : mode === "reserve too far" || lost
        ? 45
        : 26,
    y: 68,
    z: -5,
  };
  if (supplies) {
    s.storageMemory = [
      {
        position: pantry,
        dimension,
        stock: {
          rotten_flesh: 27,
          ...(mode === "reserve ordinary" || mode === "reserve lost low bread"
            ? { bread: 2 }
            : {}),
        },
        space: {},
        at: start,
      },
    ];
    blocks.set(key(pantry), "chest");
  }
  if (mode === "protected soil") {
    const p = { ...anchor, z: 15 };
    s.zones = [{ id: 1, kind: "protect", dimension, a: p, b: p }];
  }
  store.writeRoom(s);
  blocks.set(key(chest), "chest");
  blocks.set(key(table), "crafting_table");
  const starving =
    supplies ||
    ["hunger", "alternative", "no route", "protected soil"].includes(mode);
  const other = { ...anchor, z: 15 };
  if (
    (starving && mode !== "no route") ||
    mode === "early detour" ||
    mode.startsWith("healthy")
  )
    blocks.set(key(other), "farmland");
  if (lost) {
    for (const p of s.garden.plots) blocks.set(key(p), "water");
  }
  let position =
    low || mode === "reserve lost fed"
      ? { x: 12, y: 68, z: 0 }
      : mode === "bread"
        ? { ...work, x: 7 }
        : work;
  let visible = false;
  const room = new ControlRoom(
    store,
    {
      ...world,
      block: (p) =>
        mode === "reserve lost unknown" && key(p) === key(other)
          ? null
          : world.block(p),
      context: () => ({
        ...world.context(),
        position,
        health: hurt
          ? 3
          : low || mode === "reserve lost fed"
            ? 13
            : mode.startsWith("healthy")
              ? 17
              : 11,
        food: hurt
          ? visible && mode.endsWith("fed")
            ? 18
            : 14
          : low
            ? 6
            : mode === "reserve lost fed"
              ? 7
              : starving
                ? 0
                : mode.startsWith("healthy")
                  ? 14
                  : 8,
        stock: {
          iron_pickaxe: 1,
          stone_hoe: 1,
          wheat_seeds: lost && mode !== "reserve lost seeds" ? 0 : 4,
          raw_iron: 33,
          torch: 5,
        },
      }),
      baseChests: () => (visible && supplies ? [pantry] : []),
      foodCrops: () => [],
      safeApproach: (p: Point) =>
        mode === "healthy unsafe"
          ? false
          : !mode.endsWith("unsafe") || key(p) !== key(pantry),
    },
    agent,
  );
  const next = () =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inWater: visible && (mode === "water" || mode === "reserve in water"),
        },
        perception: {
          ...view.perception,
          ...(visible && mode === "threat"
            ? {
                nearbyHostiles: {
                  entities: [
                    {
                      name: "zombie",
                      distance: 4,
                      health: 20,
                      position: { ...position, z: 4, dimension },
                    },
                  ],
                },
              }
            : {}),
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  if (mode.includes("nearby")) {
    // The field contact expired before we reached this pantry.
    visible = true;
    const first = next();
    if (mode.endsWith("unsafe")) expect(first?.take).toBeUndefined();
    else expect(first?.take).toMatchObject({ item: "rotten_flesh", count: 1 });
    return;
  }
  const first = next();
  if (!first?.visitField) throw Error("expected direct field visit");
  let current = true;
  await room.supply(
    first,
    async () => {
      current = false;
      return null;
    },
    () => current,
    () => mode !== "hunger",
  );
  visible = true;
  position = { x: 13, y: 68, z: 0 };
  clock.mockReturnValue(
    start +
      (mode.startsWith("early") || mode.startsWith("healthy")
        ? 3000
        : mode === "reserve expired"
          ? 61000
          : 55600),
  );
  if (mode !== "soon") {
    const action = next();
    if (hurt && mode !== "reserve lost hurt") {
      expect(action?.take?.item).not.toBe("rotten_flesh");
      expect(action?.visitField).not.toBe(true);
      return;
    }
    expect(room.awaitingHarvest).toBe(false);
    if (mode === "bread")
      expect(action).toMatchObject({
        take: { item: "bread" },
        op: { kind: "move_to", position: { y: 26 } },
      });
    if (mode === "early" || mode === "healthy unsafe")
      expect(action?.visitField).not.toBe(true);
    if (mode === "hunger" || mode === "no route" || mode === "protected soil")
      expect(action?.op).toEqual(first.op);
    if (mode === "reserve lost low bread")
      expect(action?.take?.item).toBe("bread");
    if (
      mode === "reserve" ||
      mode === "reserve lost" ||
      mode === "reserve lost low" ||
      mode === "reserve lost hurt"
    )
      expect(action).toMatchObject({
        take: { item: "rotten_flesh", count: 1 },
        op: { kind: "move_to", position: { y: 68 } },
      });
    else if (lost) expect(action?.take?.item).not.toBe("rotten_flesh");
    if (mode === "reserve expired") expect(action?.op).toEqual(first.op);
    if (mode === "reserve ordinary") expect(action?.take?.item).toBe("bread");
    if (mode === "reserve in water")
      expect(action?.take?.item).not.toBe("rotten_flesh");
    if (
      mode === "alternative" ||
      mode === "early detour" ||
      mode === "healthy detour" ||
      mode === "reserve unsafe" ||
      mode === "reserve too far"
    ) {
      expect(action?.op).toMatchObject({ position: { z: 15.5, y: 63 } });
      expect(action?.op?.kind).toBe("move_to");
      expect(action?.visitField).toBe(true);
    }
    return;
  }
  expect(next()).toBeUndefined();
  expect(room.awaitingHarvest).toBe(true);
  clock.mockReturnValue(start + 59999);
  expect(room.provisionDue).toBe(false);
  clock.mockReturnValue(start + 60000);
  expect(next()?.visitField).toBe(true);
});

const fieldRoutes = [
  "climb",
  "returned",
  "contact",
  "hurt",
  "cancel",
  "pack",
  "turn",
  "rim",
  "bank",
  "distant",
  "protected",
  "locked",
  "gap",
  "recovering",
] as const;
it.each(fieldRoutes)(
  "follows a connected switchback to a known field (%s)",
  async (mode) => {
    const { store, world, agent, state, blocks } = setup();
    const s = state(),
      dimension = "overworld";
    const work = { x: 0, y: 26, z: 0 },
      chest = { ...work, z: 1 },
      table = { ...work, z: -1 };
    const anchor = { x: 12, y: 57, z: 3 };
    s.landmarks = { home: { x: 28, y: 80, z: 3 } };
    s.relay = {
      dimension,
      work,
      entry: { ...work, x: -1 },
      chest,
      crafting_table: table,
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    s.garden = {
      dimension,
      anchor,
      plots: [0, 1, 2, 3].map((n) => ({ ...anchor, z: 3 + n })),
    };
    if (mode === "pack")
      s.storageMemory = [
        {
          position: chest,
          dimension,
          stock: { wheat_seeds: 10 },
          space: {},
          at: Date.now(),
        },
      ];
    const turn = { x: -16, y: 42, z: 1 };
    if (mode === "protected")
      s.zones = [{ dimension, kind: "protect", id: 1, a: turn, b: turn }];
    if (mode === "locked") s.locks = ["move_to"];
    store.writeRoom(s);
    blocks.set(key(chest), "chest");
    blocks.set(key(table), "crafting_table");
    const floor = (x: number, y: number, z: number) =>
      blocks.set(key({ x, y: y - 1, z }), "stone");
    for (let i = 0; i <= 16; i++) {
      floor(-i, 26 + i, 0);
      floor(i - 16, 42 + i, 3);
    }
    if (mode !== "gap") floor(-16, 42, 1);
    floor(-16, 42, 2);
    // A washed-out row leaves a visible edge, or a gap too wide to inspect.
    const end =
      mode === "rim" ? 9 : mode === "bank" ? 10 : mode === "distant" ? 6 : 11;
    for (let x = 1; x <= end; x++)
      floor(x, mode === "bank" ? 58 + Math.min(2, x) : 58, 3);
    blocks.set(key(anchor), "farmland");
    let hurt = false,
      left = false;
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        health: mode === "recovering" || mode === "returned" || hurt ? 8 : 13,
        food: mode === "recovering" ? 19 : 16,
        position:
          mode === "turn" || left
            ? { x: -15.5, y: 42, z: 0.5 }
            : { ...work, x: 0.5, z: 0.5 },
        stock: {
          stone_pickaxe: 1,
          torch: 8,
          wheat: 2,
          stone_hoe: mode === "pack" ? 1 : 0,
        },
      }),
    };
    const room = new ControlRoom(store, w, agent);
    const next = () => room.provision(view, () => false);
    if (mode === "returned") {
      // A missed outward move leaves an empty return to the relay.
      const tree = { ...anchor, x: 35 };
      await room.supply(
        {
          phase: "採木",
          timber: tree,
          op: { kind: "move_to", position: tree, range: 1 },
        },
        async () => null,
        () => true,
      );
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
      onTestFinished(() => {
        clock.mockRestore();
      });
    }
    const step = next();
    if (mode === "returned") {
      if (!step?.visitField) throw new Error("missing direct field trip");
      let active = true;
      await room.supply(
        step,
        async () => {
          left = true;
          active = false;
          return null;
        },
        () => active,
        () => true,
      );
      blocks.delete(key({ x: -16, y: 41, z: 2 }));
      blocks.delete(key({ x: -16, y: 41, z: 3 }));
      const retry = next();
      expect(retry?.timberReturn).toBeUndefined();
      expect(retry?.phase ?? "").not.toMatch(/原木の調達|伐採後/u);
      return;
    }
    if (mode === "contact" || mode === "hurt" || mode === "cancel") {
      if (step?.visitField !== false || step.op?.kind !== "move_to")
        throw Error("missing field waypoint");
      const now = Date.now(),
        clock = vi.spyOn(Date, "now").mockReturnValue(now);
      onTestFinished(() => {
        clock.mockRestore();
      });
      let active = true;
      await room.supply(
        step,
        async () => {
          active = false;
          hurt = mode === "hurt";
          return null;
        },
        () => active,
        () => mode === "contact",
      );
      clock.mockReturnValue(now + 1000);
      if (mode === "cancel") expect(next()?.op).toEqual(step.op);
      else expect(next()?.op).not.toEqual(step.op);
      clock.mockReturnValue(now + 11000);
      const retry = next();
      if (mode === "hurt")
        expect(retry).toMatchObject({
          visitField: true,
          op: { kind: "move_to", position: { y: 58 } },
        });
      else expect(retry?.op).toEqual(step.op);
      return;
    }
    if (mode === "pack") {
      expect(step).toMatchObject({
        op: { kind: "open_window" },
        take: { item: "wheat_seeds", count: 2 },
      });
      return;
    }
    if (
      mode === "climb" ||
      mode === "turn" ||
      mode === "rim" ||
      mode === "bank"
    ) {
      expect(step?.visitField).toBe(false);
      expect(step?.op?.kind).toBe("move_to");
      if (step?.op?.kind !== "move_to") throw Error();
      if (mode === "climb") expect(step.op.position.x).toBeLessThan(0);
      expect(step.op.position.y).toBeGreaterThan(mode === "turn" ? 42 : 26);
    } else expect(step?.visitField).toBeUndefined();
  },
);

it("uses short safe legs to return to known crops when rest cannot restore health", () => {
  const { store, world, agent, state } = setup();
  const anchor = { x: 44, y: 69, z: 0 };
  const s = state();
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  store.writeRoom(s);
  let wheat = 0,
    x = 0,
    tick = 400,
    food = 17,
    health = 7,
    rain = false,
    thunder = false,
    safe = true,
    seen = false;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x },
      stock: { wheat },
      rain,
      tick,
      food,
      health,
    }),
    block: (p: Point) =>
      p.x === 44 && seen
        ? p.y === 70
          ? "wheat"
          : "farmland"
        : p.y === 69
          ? "grass_block"
          : "air",
    foodCrops: () => (seen ? [{ ...anchor, y: 70 }] : []),
    cropAge: () => 7,
    safeApproach: () => safe,
    thunderstorm: () => thunder,
  };
  const observed = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        entities: [],
        candidateSearchMayBeTruncated: false,
        omittedEntityCandidates: 0,
      },
    },
  } as unknown as PlayerBodyObservation;
  const next = () =>
    new ControlRoom(store, w, agent).provision(observed, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  rain = true;
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false),
  ).toHaveProperty("op.kind", "move_to");
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  thunder = true;
  expect(next()?.op?.kind).toBe("move_to");
  thunder = false;
  const danger = {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        ...observed.perception.nearbyHostiles,
        entities: [{ health: 20, distance: 14 }],
      },
    },
  } as unknown as PlayerBodyObservation;
  expect(
    new ControlRoom(store, w, agent).provision(danger, () => false),
  ).toHaveProperty("op.kind", "move_to");
  safe = false;
  expect(next()?.op?.kind).toBe("move_to");
  safe = true;
  tick = 14000;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  tick = 400;
  food = 19;
  expect(next()?.op?.kind).toBe("move_to");
  food = 17;
  health = 3;
  expect(next()?.op?.kind).toBe("move_to");
  health = 7;
  s.zones = [
    { id: 1, dimension: "overworld", kind: "protect", a: anchor, b: anchor },
  ];
  store.writeRoom(s);
  const detour = next();
  expect(detour?.op?.kind).toBe("move_to");
  expect(detour).toHaveProperty("survey");
  expect(detour?.visitField).not.toBe(true);
  s.zones = [];
  store.writeRoom(s);
  x = 22;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 44.5 } });
  wheat = 17;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  wheat = 2;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 44.5 } });
  x = 42;
  seen = true;
  expect(next()?.op).toMatchObject({ kind: "dig", position: { x: 44, y: 70 } });
  food = 20;
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { x: 20.5 },
  });
});

it.each([false, true])(
  "avoids blind travel while hurt but follows visible food (return %s)",
  async (returned) => {
    const { store, world, agent, state } = setup();
    const s = state();
    s.landmarks = { home: origin };
    store.writeRoom(s);
    const crop = { ...origin, x: 13 };
    let position = origin,
      food = 13,
      health = 20,
      ripe = false;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, health, food }),
        safeApproach: () => true,
        block: (p: Point) =>
          ripe && p.x === crop.x && p.z === 0 && p.y === 70
            ? "wheat"
            : p.y === 69
              ? p.x === crop.x && p.z === 0
                ? "farmland"
                : "grass_block"
              : "air",
        foodCrops: () => (ripe ? [crop] : []),
        cropAge: () => 7,
      },
      agent,
    );
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    const next = () => room.provision(view, () => false);
    if (returned) {
      for (const back of [false, true]) {
        const step = next();
        if (!step || step.op?.kind !== "move_to") throw Error("missing trip");
        expect(step).toMatchObject({ returning: back });
        const to = step.op.position;
        await room.supply(
          step,
          async () => {
            position = to;
            return view;
          },
          () => true,
        );
      }
      clock.mockReturnValue(Date.now() + 25000);
    }
    health = 7.3;
    food = 18;
    expect(next()?.op?.kind).not.toBe("move_to");
    clock.mockReturnValue(Date.now() + 6000);
    health = 5;
    food = 8;
    expect(next()?.op?.kind).not.toBe("move_to");
    clock.mockReturnValue(Date.now() + 6000);
    ripe = true;
    expect(next()).toMatchObject({
      expectedBlock: "wheat",
      op: { kind: "move_to" },
    });
    position = { ...origin, x: 11 };
    expect(next()?.op).toMatchObject({ kind: "dig", position: crop });
    ripe = false;
    health = food = 20;
    position = origin;
    clock.mockReturnValue(Date.now() + 200000);
    expect(next()).toMatchObject({ returning: false });
  },
);

it("forages without a known field before leaving shelter for an iron tool", () => {
  const { store, world, blocks, state, agent } = setup();
  const survey = new Survey(
    () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
    "test",
  );
  const home = origin,
    table = { ...origin, x: -9 },
    bush = { ...origin, x: 3 };
  const s = state();
  s.landmarks = { home };
  blocks.set(key(table), "crafting_table");
  blocks.set(key(bush), "sweet_berry_bush");
  let health = 4,
    food = 6,
    berries = true;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      health,
      food,
      stock: { iron_ingot: 3, stick: 2, torch: 16 },
    }),
    recipe: survey.recipe.bind(survey),
    ripeBerries: () => (berries ? [bush] : []),
  };
  const next = (danger = false) => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => danger);
  };
  const outside = { kind: "move_to", position: { x: -8.5, y: 70, z: 0.5 } };
  const first = next();
  expect(first?.op).toMatchObject({ kind: "use", target: { position: bush } });
  s.locks = ["use"];
  expect(next()?.op?.kind).not.toBe("use");
  s.locks = [];
  expect(next(true)?.op?.kind).not.toBe("use");
  berries = false;
  expect(next()?.op ?? {}).not.toMatchObject(outside);
  food = health = 20;
  expect(next()?.op).toMatchObject(outside);
});

it.each(["ground", "scaffold", "away"])(
  "interrupts a live harvest for a distant food plot after injury (%s)",
  async (mode) => {
    const raised = mode === "scaffold";
    const { store, state, world, blocks, agent } = setup();
    const anchor = { x: 127, y: 69, z: 0 };
    const s = state();
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    if (mode === "away") s.landmarks = { home: { ...origin, x: -92 } };
    store.writeRoom(s);
    const crop = { ...origin, x: 12 };
    const root = { ...origin, x: 3 };
    const at = (dy: number) => ({ ...root, y: root.y + dy });
    for (let i = 0; i < 9; i++) blocks.set(key(at(i)), "oak_log");
    blocks.set(key(at(9)), "oak_leaves");
    blocks.set(key({ ...origin, z: 2 }), "crafting_table");
    const survey = new Survey(
      () => ({ registry: minecraftData("26.1") }) as unknown as Bot,
      "test",
    );
    const stock = { dirt: 8, oak_log: 0, wooden_axe: 1, stick: 2 };
    let position = origin,
      health = 20;
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        health,
        food: 16,
        stock: { ...stock },
      }),
      recipe: survey.recipe.bind(survey),
      block: (p: Point) =>
        p.y === 69
          ? p.x === crop.x
            ? "farmland"
            : "grass_block"
          : world.block(p),
      visibleFloor: (p: Point) =>
        p.y === 70 || world.block({ ...p, y: p.y - 1 }) !== "air",
      trees: () => [root],
      foodCrops: () => (blocks.has(key(crop)) ? [crop] : []),
      cropAge: () => 7,
    };
    const room = new ControlRoom(store, w, agent);
    const next = () => room.provision(view, () => false);
    const run = async (a: ReturnType<typeof next>) => {
      if (!a?.harvest) throw Error("Expected a live harvest");
      await room.supply(
        a,
        async (op, _, expected, confirm) => {
          if (op.kind === "move_to") position = op.position;
          else if (op.kind === "place") {
            expect(op.item).toBe("dirt");
            blocks.set(key(op.position), op.item);
            stock.dirt--;
          } else if (op.kind === "dig") {
            expect(confirm?.()).toBe(true);
            expect(w.block(op.position)).toBe(expected);
            if (expected === "oak_log") stock.oak_log++;
            blocks.delete(key(op.position));
          } else throw Error("Unexpected harvest operation");
          return view;
        },
        () => true,
      );
    };
    await run(timberStep(w, w.context(), "tree", () => true));
    expect(stock.oak_log).toBe(1);
    if (raised) {
      for (let i = 0; i < 12 && stock.dirt === 8; i++) await run(next());
      expect(stock.dirt).toBe(7);
    }
    // With the very same hunger, a healthy player would continue the crown.
    const ready = room.provision(view, () => false, "preview");
    expect(ready?.harvest?.root).toEqual(root);
    expect(ready?.op?.kind).toBe(raised ? "place" : "dig");
    health = 5;
    if (raised) {
      blocks.set(key(crop), "wheat");
      const foot = { ...root, x: root.x + 1 };
      const recover = next();
      expect(recover?.op).toEqual({ kind: "dig", position: foot });
      await run(recover);
      expect(w.block(foot)).toBe("air");
      expect(room.provision(view, () => false, "preview")?.expectedBlock).toBe(
        "wheat",
      );
      blocks.delete(key(crop));
    }
    const leg = next();
    expect(leg).toMatchObject({ visitField: false, op: { kind: "move_to" } });
    if (leg?.op?.kind !== "move_to") throw Error("Missing recovery leg");
    expect(leg.op.position.x - position.x).toBeGreaterThanOrEqual(5);
    expect(w.block(at(8))).toBe("oak_log");
    expect(w.block(root)).toBe("oak_log");
    const site = position;
    position = { ...origin, x: 125 };
    health = 20;
    expect(next()?.harvest).toBeUndefined();
    position = site;
    const resumed = next();
    expect(resumed?.harvest?.root).toEqual(root);
    expect(resumed?.op?.kind).toBe(raised ? "place" : "dig");
  },
);

it("chooses food and a tended field before a distant blind inspection and resumes checking after recovery", () => {
  const { store, world, agent, blocks, state } = setup();
  const chest = { ...origin, x: -28 };
  const s = state();
  const anchor = { x: 10, y: 69, z: 0 };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z: anchor.z + z })),
  };
  s.landmarks = { home: origin };
  store.writeRoom(s);
  blocks.set(key(chest), "chest");
  // This field still exists even when its plants are out of sight.
  for (const p of s.garden.plots) blocks.set(key(p), "farmland");
  let health = 0.7,
    food = 17;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), health, food }),
      baseChests: () => [chest],
      foodCrops: () => [],
      safeApproach: () => true,
    },
    agent,
  );
  const next = (threat = false) =>
    room.provision(
      threat
        ? ({
            ...view,
            perception: {
              ...view.perception,
              nearbyHostiles: {
                entities: [
                  {
                    health: 20,
                    distance: 9.8,
                    position: { ...origin, x: -10, dimension: "overworld" },
                  },
                ],
              },
            },
          } as unknown as PlayerBodyObservation)
        : view,
      () => threat,
    );
  expect(next(true)).toMatchObject({ visitField: true });
  expect(next()).toMatchObject({ visitField: true });
  health = food = 20;
  expect(next(true)).not.toHaveProperty("storage");
  expect(next()).toMatchObject({ storage: { position: chest } });
});

it.each(["in reach", "known food", "only lead", "alternate"])(
  "keeps recovery options when an inspection competes with a meal (%s)",
  (mode) => {
    const { store, world, agent, blocks, state } = setup();
    const chest = { ...origin, x: mode === "in reach" ? 2 : 7 };
    const s = state();
    const anchor = { x: -10, y: 69, z: 0 };
    if (mode !== "only lead")
      s.garden = {
        dimension: "overworld",
        anchor,
        plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
      };
    s.landmarks = { home: origin };
    s.losses = [
      {
        site: { ...origin, x: 30 },
        dimension: "overworld",
        at: Date.now() - 35000,
        failed: false,
      },
    ];
    if (mode === "known food")
      s.storageMemory = [
        {
          position: chest,
          dimension: "overworld",
          at: Date.now(),
          stock: { bread: 4 },
          space: {},
        },
      ];
    store.writeRoom(s);
    blocks.set(key(chest), "chest");
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), health: 7, food: 17 }),
        baseChests: () => [chest],
        foodCrops: () => [],
      },
      agent,
    );
    const next = room.provision(view, () => false);
    if (mode === "alternate") expect(next).toMatchObject({ visitField: true });
    else if (mode === "known food")
      expect(next).toMatchObject({ take: { item: "bread" } });
    else
      expect(next).toMatchObject({
        storage: { position: chest },
        op: { kind: mode === "in reach" ? "open_window" : "move_to" },
      });
  },
);

it("breaks a long low-health return into observed steps toward the base at night", () => {
  const { store, world, agent, blocks } = setup();
  const state = roomSchema.parse(store.readRoom());
  state.landmarks = { home: origin };
  store.writeRoom(state);
  for (let x = -4; x <= 60; x++)
    for (let z = -5; z <= 5; z++)
      blocks.set(key({ x, y: origin.y - 1, z }), "grass_block");
  const step = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        tick: 19000,
        health: 11,
        position: { ...origin, x: 49 },
      }),
      safeApproach: () => true,
      beds: () =>
        [origin, { ...origin, x: 69 }].map((head) => ({
          head,
          foot: head,
          indoor: true,
          occupied: false,
          unsafe: false,
        })),
    },
    agent,
  ).provision(view, () => false);
  expect(step?.op?.kind).toBe("move_to");
  if (step?.op?.kind === "move_to") {
    expect(step.op.position.x).toBeGreaterThanOrEqual(25);
    expect(step.op.position.x).toBeLessThan(49);
  }
});

it("switches away from submerged losses for both gear and ordinary supplies", () => {
  const { world, store, agent } = setup();
  const state = roomSchema.parse(store.readRoom());
  state.losses = [
    {
      dimension: "overworld",
      site: origin,
      at: Date.now() - 15000,
      failed: false,
    },
  ];
  const drops = ["iron_sword", "bread"].map((name, id) => ({
    id,
    distance: 5,
    position: { ...origin, dimension: "overworld" },
    droppedItem: { name, count: 1 },
  }));
  const nearby = {
    ...view,
    perception: { ...view.perception, nearbyDroppedItems: { entities: drops } },
  } as unknown as PlayerBodyObservation;
  const next = (water: boolean) => {
    store.writeRoom(state);
    return new ControlRoom(
      store,
      {
        ...world,
        block: (p) =>
          water && p.x === origin.x && p.z === origin.z
            ? "water"
            : world.block(p),
        context: () => ({ ...world.context(), stock: {} }),
      },
      agent,
    ).provision(nearby, () => false)?.op?.kind;
  };
  expect(next(true)).not.toBe("collect_item");
  expect(next(false)).toBe("collect_item");
  if (state.losses[0]) state.losses[0].failed = true;
  expect(next(true)).not.toBe("collect_item");
  expect(next(false)).toBe("collect_item");
});

it("revisits a recent iron haul outside tracking range before routine work", () => {
  const { store, world, agent } = setup();
  const state = roomSchema.parse(store.readRoom());
  const loss = {
    dimension: "overworld",
    at: Date.now() - 60000,
    site: { ...origin, y: origin.y - 63 },
    failed: false,
    carried: ["raw_iron"],
  };
  state.losses = [loss];
  const next = () => {
    store.writeRoom(state);
    return new ControlRoom(store, world, agent).provision(view, () => false);
  };
  expect(next()?.op).toMatchObject({
    kind: "move_to",
    position: { y: loss.site.y },
  });
  loss.failed = true;
  expect(next()?.phase ?? "").not.toContain("失った原石");
});

it("does not turn back for another visible item after losing a pursuer", () => {
  const { world, agent, store } = setup();
  const state = roomSchema.parse(store.readRoom());
  const site = { ...origin, x: 7 };
  const loss = {
    dimension: "overworld",
    at: Date.now() - 30000,
    site,
    failed: false,
    carried: ["iron_sword"],
  };
  state.losses = [loss];
  store.writeRoom(state);
  const room = new ControlRoom(store, world, agent);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => {
    clock.mockRestore();
  });
  const clear = {
    ...view,
    self: { ...view.self, health: 16, position: origin },
    perception: {
      ...view.perception,
      nearbyHostiles: { entities: [] },
      nearbyDroppedItems: {
        entities: [
          {
            id: 5,
            distance: 7,
            position: { ...site, dimension: "overworld" },
            droppedItem: { name: "iron_sword", count: 1 },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  const chase = {
    ...clear,
    perception: {
      ...clear.perception,
      nearbyHostiles: {
        entities: [
          {
            health: 20,
            distance: 3,
            position: { ...site, x: 3, dimension: "overworld" },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  room.noteContestedLoss(chase);
  clock.mockReturnValue(Date.now() + 1000);
  room.noteContestedLoss(clear);
  expect(room.contestedPickup(clear, site)).toBe(true);
  expect(room.provision(clear, () => false, "preview")?.op?.kind).not.toBe(
    "collect_item",
  );
  expect(room.contestedPickup(clear, origin)).toBe(false);
  expect(room.contestedPickup(clear, { ...origin, x: -7 })).toBe(false);
  clock.mockReturnValue(Date.now() + 5501);
  expect(room.provision(clear, () => false, "preview")?.op).toEqual({
    kind: "collect_item",
    entityId: 5,
  });
});

it.each([
  "arrived",
  "far",
  "same",
  "gone",
  "wall",
  "ledge",
  "water",
  "enemy",
  "protected",
  "outside",
  "second miss",
] as const)(
  "limits alternate recovery after a failed pickup to reachable gear (%s)",
  async (mode) => {
    const { world, store, agent, state, blocks } = setup();
    const dimension = "overworld";
    const site = { ...origin, x: 10 };
    const alternate = { ...origin, x: 13 };
    const data = state();
    data.losses = [
      {
        site,
        dimension,
        at: Date.now() - 30000,
        failed: false,
        carried: [
          "netherite_pickaxe",
          "diamond_chestplate",
          "diamond_leggings",
        ],
      },
    ];
    if (mode === "protected")
      data.zones = [
        { id: 1, kind: "protect", dimension, a: alternate, b: alternate },
      ];
    store.writeRoom(data);
    let position = origin;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position }),
        block: (p) => blocks.get(key(p)) ?? (p.y === 69 ? "stone" : "air"),
      },
      agent,
    );
    function plan(first = false, third = false) {
      const item = (name: string, id: number, point: Point) => ({
        id,
        position: { ...point, dimension },
        distance: Math.hypot(position.x - point.x, position.y - point.y),
        droppedItem: { name, count: 1 },
      });
      const observed = {
        ...view,
        self: {
          ...view.self,
          health: 20,
          position,
          equipment: {
            torso: { name: "iron_chestplate", durability: 100 },
            legs: { name: "iron_leggings", durability: 100 },
          },
        },
        perception: {
          ...view.perception,
          nearbyHostiles: {
            entities:
              mode === "enemy" && !first
                ? [
                    {
                      position: { ...site, dimension },
                      health: 20,
                      distance: 3,
                    },
                  ]
                : [],
          },
          nearbyDroppedItems: {
            entities: [
              ...(first || mode !== "gone"
                ? [item("netherite_pickaxe", 51, site)]
                : []),
              ...(mode === "same" || mode === "gone"
                ? []
                : [item("diamond_chestplate", 52, alternate)]),
              ...(third
                ? [item("diamond_leggings", 53, { ...site, x: 11 })]
                : []),
            ],
          },
        },
      } as unknown as PlayerBodyObservation;
      return room.provision(observed, () => false);
    }
    const initial = plan(true);
    if (!initial || !("loss" in initial))
      throw Error("missing initial recovery");
    expect(initial.op).toEqual({ kind: "collect_item", entityId: 51 });
    await room.supply(
      initial,
      async () => {
        if (mode !== "far") position = site;
        return null;
      },
      () => true,
    );
    expect(state().losses[0]?.failed).toBe(true);
    if (mode === "wall") blocks.set(key({ ...site, x: 11 }), "stone");
    if (mode === "water") blocks.set(key(alternate), "water");
    if (mode === "ledge") alternate.y--;
    if (mode === "outside") position = { ...origin, x: 16 };
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 600);
    try {
      const next = plan();
      if (mode === "arrived" || mode === "second miss") {
        if (!next || !("loss" in next)) throw Error("missed reachable gear");
        expect(next.op).toEqual({ kind: "collect_item", entityId: 52 });
        if (mode === "second miss") {
          await room.supply(
            next,
            async () => null,
            () => true,
          );
          clock.mockReturnValue(Date.now() + 600);
          const again = plan(false, true);
          expect(again && "loss" in again).not.toBe(true);
        }
      } else {
        expect(next && "loss" in next).not.toBe(true);
        expect(next?.op?.kind).not.toBe("collect_item");
      }
    } finally {
      clock.mockRestore();
    }
  },
);

it.each([
  ["iron_sword", 4, false, 15, true],
  ["iron_leggings", 4.36, true, 12, true],
  ["iron_leggings", 0.06, true, 12, true],
  ["iron_leggings", 12, true, 12, false],
  ["iron_sword", 6, false, 15, false],
  ["iron_sword", 4, true, 3, false],
  ["bread", 4, true, 3, false],
] as const)(
  "rechecks a live %s after the loss timer with health %s, contested %s, distance %s",
  (name, health, contested, x, defer) => {
    const { world, store, agent } = setup();
    const site = { ...origin, x };
    const state = roomSchema.parse({
      losses: [
        {
          site,
          at: Date.now() - 345000,
          dimension: "overworld",
          contested,
          failed: false,
        },
      ],
    });
    store.writeRoom(state);
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), health, food: 16 }) },
      agent,
    );
    const observed = {
      ...view,
      self: { ...view.self, position: origin, health, food: 16 },
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 5,
              distance: x,
              position: { ...site, dimension: "overworld" },
              droppedItem: { name, count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    expect(room.atLoss(site, "overworld")).toBe(false);
    const step = room.provision(observed, () => false);
    if (defer) expect(step?.op?.kind).not.toBe("collect_item");
    else expect(step?.op).toMatchObject({ kind: "collect_item", entityId: 5 });
    expect(room.contestedPickup(observed, site, name)).toBe(defer);
    expect(room.contestedPickup(observed, site, "bread")).toBe(false);
    expect(room.contestedPickup(observed, site)).toBe(false);
  },
);

it("breaks off contested recovery across sword, supplies and blind iron search", () => {
  const { world, agent, store } = setup();
  const state = roomSchema.parse(store.readRoom());
  const site = { ...origin, x: 15 };
  const loss = {
    dimension: "overworld",
    at: Date.now() - 30000,
    site,
    failed: false,
    carried: ["raw_iron", "iron_sword"],
  };
  state.losses = [loss];
  const plan = (
    name: string | null,
    enemy: number | null,
    health = 20,
    remember = false,
  ) => {
    store.writeRoom(state);
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), health }) },
      agent,
    );
    const observed = {
      ...view,
      self: { ...view.self, position: origin },
      perception: {
        ...view.perception,
        nearbyHostiles: {
          entities:
            enemy === null
              ? []
              : [
                  {
                    health: 20,
                    distance: enemy,
                    position: { ...origin, x: enemy, dimension: "overworld" },
                  },
                ],
        },
        nearbyDroppedItems: {
          entities: name
            ? [
                {
                  id: 5,
                  distance: Math.hypot(15, site.y - origin.y),
                  position: { ...site, dimension: "overworld" },
                  droppedItem: { name, count: 1 },
                },
              ]
            : [],
        },
      },
    } as unknown as PlayerBodyObservation;
    if (remember) {
      room.noteContestedLoss(observed);
      state.losses = roomSchema.parse(store.readRoom()).losses;
    }
    expect(room.contestedPickup(observed, { ...origin, x: -24 })).toBe(false);
    return room.provision(observed, () => false);
  };
  for (const name of ["iron_sword", "bread", null]) {
    const a = plan(name, 9, 2);
    expect(a?.op?.kind).not.toBe("collect_item");
    expect(a?.phase ?? "").not.toContain("失った原石");
  }
  expect(plan("iron_sword", 16)?.op?.kind).not.toBe("collect_item");
  expect(plan(null, 7)?.phase ?? "").not.toContain("失った原石");
  // After escape the enemy is gone but the trip is still too long.
  for (const name of ["iron_sword", "raw_iron", "bread"])
    expect(plan(name, null, 0.3)?.op?.kind).not.toBe("collect_item");
  expect(plan("iron_sword", null, 12)?.op?.kind).toBe("collect_item");
  const hurt = {
    ...view,
    self: { ...view.self, position: origin, health: 0.3 },
    perception: { ...view.perception, nearbyHostiles: { entities: [] } },
  } as unknown as PlayerBodyObservation;
  const choice = new ControlRoom(store, world, agent);
  expect(choice.contestedPickup(hurt, site)).toBe(true);
  expect(choice.contestedPickup(hurt, { ...origin, x: 3 })).toBe(false);
  expect(choice.contestedPickup(hurt, { ...origin, x: -20 })).toBe(false);
  expect(plan(null, null, 2)?.phase ?? "").not.toContain("失った原石");
  expect(plan(null, null)?.phase).toContain("失った原石");
  expect(plan("iron_sword", null, 6)?.op?.kind).toBe("collect_item");
  plan(null, 7, 20, true);
  expect(plan("iron_sword", null, 6)?.op?.kind).not.toBe("collect_item");
  expect(plan("iron_sword", null, 12)?.op?.kind).toBe("collect_item");
  expect(plan(null, null)?.phase ?? "").not.toContain("失った原石");
  expect(plan("iron_sword", null)?.op).toEqual({
    kind: "collect_item",
    entityId: 5,
  });
  // The drop remains tracked from the gallery above the fight.
  const upper = { ...origin, y: origin.y + 14 };
  const room = new ControlRoom(store, world, agent);
  const above = {
    ...view,
    self: { ...view.self, position: upper },
    perception: { ...view.perception, nearbyHostiles: { entities: [] } },
  } as unknown as PlayerBodyObservation;
  expect(room.contestedPickup(above, site)).toBe(true);
  expect(room.contestedPickup(above, { ...site, y: upper.y })).toBe(false);
  expect(room.contestedPickup(above, { ...site, x: site.x + 20 })).toBe(false);
  const previousY = site.y;
  site.y -= 14;
  state.losses = [{ ...loss, site, contested: true }];
  for (const name of ["raw_iron", "iron_sword", "bread"])
    expect(plan(name, null)?.op?.kind).not.toBe("collect_item");
  state.losses = [loss];
  expect(plan("iron_sword", null)?.op?.kind).toBe("collect_item");
  site.y = previousY;
  state.losses = [loss];
  loss.failed = true;
  expect(plan(null, null)?.phase ?? "").not.toContain("失った原石");
  loss.failed = false;
  state.losses.push({ ...loss, at: loss.at - 30000 });
  expect(plan(null, null)?.phase ?? "").not.toContain("失った原石");
  expect(plan("iron_sword", null)?.op).toEqual({
    kind: "collect_item",
    entityId: 5,
  });
});

it.each(["at death", "after death", "never"])(
  "remembers a bread pile under a ledge only when threatened %s",
  (when) => {
    const { world, store, agent, room } = setup();
    const site = { ...origin, y: origin.y - 14 };
    const dimension = view.dimension;
    room.life("死亡", true, {
      position: site,
      dimension,
      carried: ["bread"],
      initial: undefined,
      hostileDistance: when === "at death" ? 1.7 : 18,
    });
    if (when === "after death") {
      room.noteContestedLoss({
        ...view,
        self: { ...view.self, position: site, health: 10 },
        perception: {
          ...view.perception,
          nearbyHostiles: {
            entities: [
              { health: 20, distance: 2, position: { ...site, dimension } },
            ],
          },
        },
      } as unknown as PlayerBodyObservation);
    }
    const above = {
      ...view,
      self: { ...view.self, position: origin, health: 20 },
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 5,
              distance: 14,
              position: { ...site, dimension },
              droppedItem: { name: "bread", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const restored = new ControlRoom(store, world, agent);
    expect(restored.contestedPickup(above, site)).toBe(when !== "never");
    if (when !== "never")
      expect(restored.provision(above, () => false)?.op?.kind).not.toBe(
        "collect_item",
      );
    const level = {
      ...above,
      self: { ...above.self, position: { ...above.self.position, y: site.y } },
    };
    expect(restored.contestedPickup(level, site)).toBe(false);
    const state = roomSchema.parse(store.readRoom());
    const loss = state.losses[0];
    if (!loss) throw new Error("expected a saved loss");
    loss.at -= 300001;
    store.writeRoom(state);
    expect(
      new ControlRoom(store, world, agent).contestedPickup(above, site),
    ).toBe(false);
  },
);

it("descends toward a loss and shares a failed ledge across pickup sources", async () => {
  const { world, store, agent, blocks } = setup();
  const site = { x: 5, y: 64, z: 0 };
  const state = roomSchema.parse(store.readRoom());
  state.losses = [
    {
      site,
      dimension: "overworld",
      at: Date.now() - 60000,
      failed: false,
      carried: ["raw_iron", "iron_helmet"],
    },
  ];
  store.writeRoom(state);
  const drop = (id: number, name: string, position: Point) => ({
    id,
    position: { ...position, dimension: "overworld" },
    distance: Math.hypot(position.x, position.y - origin.y),
    droppedItem: { name, count: 1 },
  });
  const helmet = drop(1, "iron_helmet", site);
  const food = drop(2, "bread", { ...site, x: 4 });
  const observe = (...entities: (typeof food)[]) =>
    ({
      ...view,
      self: { ...view.self, position: origin, health: 20 },
      perception: {
        ...view.perception,
        nearbyHostiles: { entities: [] },
        nearbyDroppedItems: { entities },
      },
    }) as unknown as PlayerBodyObservation;
  const open = () => new ControlRoom(store, world, agent);
  const room = open();
  for (let x = 1; x <= 3; x++) blocks.set(key({ x, y: 69 - x, z: 0 }), "stone");
  const first = room.provision(observe(helmet, food), () => false);
  expect(first?.op).toMatchObject({
    kind: "move_to",
    position: { x: 3.5, y: 67, z: 0.5 },
  });
  if (!first) throw Error();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  const again = open();
  expect(again.contestedPickup(observe(food), food.position)).toBe(true);
  expect(again.provision(observe(food), () => false)?.op?.kind).not.toBe(
    "collect_item",
  );
  const bank = drop(3, "bread", { ...origin, x: 2 });
  expect(again.contestedPickup(observe(bank), bank.position)).toBe(false);
  expect(open().provision(observe(food, bank), () => false)?.op).toEqual({
    kind: "collect_item",
    entityId: 3,
  });
  expect(again.contestedPickup(observe(food), { ...site, x: 15 })).toBe(false);
  const expired = roomSchema.parse(store.readRoom());
  if (!expired.losses[0]) throw Error();
  expired.losses[0].at -= 300000;
  store.writeRoom(expired);
  expect(open().contestedPickup(observe(food), food.position)).toBe(false);
});

it.each([
  "same shallows",
  "expired",
  "automatic first",
  "other pool",
  "bank gear",
  "closer",
  "within reach",
] as const)("shares shallow shore pickup failures (%s)", async (mode) => {
  const { world, store, agent, blocks } = setup();
  const dimension = "overworld";
  const site = { ...origin, x: 6 };
  const beside = { ...site, z: 1 };
  const other = { ...origin, x: -6 };
  const bank = { ...site, x: 5 };
  for (const p of [site, beside, other]) blocks.set(key(p), "water");
  let position = origin;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), position }),
      block: (p) => blocks.get(key(p)) ?? (p.y === 69 ? "stone" : "air"),
      safeApproach: () => true,
    },
    agent,
  );
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  room.life("死亡", true, {
    dimension,
    position: site,
    carried: ["diamond_pickaxe", "iron_helmet"],
    initial: undefined,
    hostileDistance: 18,
  });
  const observeDrop = (id: number, name: string, p: Point) => {
    const drop = {
      id,
      position: { ...p, dimension },
      distance: Math.hypot(position.x - p.x, position.z - p.z),
      droppedItem: { name, count: 1 },
    };
    const seen = {
      ...view,
      self: { ...view.self, position, health: 20, inWater: false },
      perception: {
        ...view.perception,
        nearbyHostiles: { entities: [] },
        nearbyDroppedItems: { entities: [drop] },
      },
    } as unknown as PlayerBodyObservation;
    return seen;
  };
  clock.mockReturnValue(now + 45000);
  const plan = (id: number, name: string, p: Point) =>
    room.provision(observeDrop(id, name, p), () => false);
  if (mode === "automatic first") {
    const seen = observeDrop(81, "diamond_pickaxe", site);
    room.noteStalledPickup(seen, seen, site);
    expect(plan(82, "bread", beside)?.op?.kind).not.toBe("collect_item");
    return;
  }
  const first = plan(81, "diamond_pickaxe", site);
  if (!first || !("loss" in first)) throw Error("missing recovery pickup");
  expect(first.op).toEqual({ kind: "collect_item", entityId: 81 });
  const execute = vi.fn(async () => {
    clock.mockReturnValue(now + 90000);
    if (mode === "closer") position = { ...origin, x: 3 };
    return null;
  });
  await room.supply(first, execute, () => true);
  expect(execute).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(now + (mode === "expired" ? 301000 : 91000));
  expect(room.contestedPickup(observeDrop(82, "bread", beside), beside)).toBe(
    mode !== "expired" && mode !== "closer",
  );
  // A later approach from land differs from progress during the failed pickup.
  if (mode === "within reach" || mode === "bank gear") position = bank;
  const next =
    mode === "bank gear"
      ? plan(82, "iron_helmet", { ...bank, z: 1 })
      : plan(82, "bread", mode === "other pool" ? other : beside);
  if (mode === "same shallows") expect(next?.op?.kind).not.toBe("collect_item");
  else expect(next?.op).toEqual({ kind: "collect_item", entityId: 82 });
});

it("does not re-enter a flooded pit via a second supply or an iron search", async () => {
  const { world, store, agent, blocks } = setup();
  const state = roomSchema.parse(store.readRoom());
  const site = { ...origin, y: origin.y - 10 };
  const loss = {
    dimension: "overworld",
    site,
    at: Date.now() - 15000,
    failed: false,
    carried: ["raw_iron", "iron_sword"],
  };
  state.losses = [loss];
  blocks.set(key(site), "water");
  store.writeRoom(state);
  const near = (name: string) =>
    ({
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: name === "iron_sword" ? 1 : 2,
              distance: 10,
              position: { ...site, x: 1, dimension: "overworld" },
              droppedItem: { name, count: 1 },
            },
          ],
        },
      },
    }) as unknown as PlayerBodyObservation;
  const room = new ControlRoom(store, world, agent);
  const first = room.provision(near("iron_sword"), () => false);
  if (!first || first.op?.kind !== "collect_item") throw Error();
  await room.supply(
    first,
    async () => null,
    () => true,
  );
  const next = (v: PlayerBodyObservation, position = origin) =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position }),
      },
      agent,
    ).provision(v, () => false);
  expect(next(near("bread"))?.op?.kind).not.toBe("collect_item");
  expect(next(view)?.phase ?? "").not.toContain("失った原石");
  expect(next(near("bread"), site)?.op?.kind).toBe("collect_item");
  state.losses.push({
    ...loss,
    site: { ...site, x: 4, z: 14 },
    at: Date.now() - 45000,
  });
  store.writeRoom(state);
  expect(next(near("iron_sword"))?.op?.kind).not.toBe("collect_item");
  expect(next(view)?.phase ?? "").not.toContain("失った原石");
  blocks.clear();
  expect(next(near("iron_sword"))?.op?.kind).toBe("collect_item");
});

it("filters submerged repair drops once while keeping shore alternatives and the original observation", () => {
  const { world, store, agent, blocks } = setup();
  const site = { ...origin, y: origin.y - 6 };
  const state = roomSchema.parse(store.readRoom());
  state.landmarks = { home: origin };
  state.repairs = [
    {
      position: { ...origin, x: -1 },
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  blocks.set(key({ ...origin, x: -1, y: origin.y - 1 }), "stone");
  const loss = {
    dimension: "overworld",
    site,
    at: Date.now() - 15000,
    failed: true,
  };
  state.losses = [loss];
  store.writeRoom(state);
  blocks.set(key(site), "water");
  const entities = [site, { ...site, x: 1 }, { ...origin, x: 3 }].map(
    (p, id) => ({
      id: id + 1,
      distance: id === 2 ? 3 : 7,
      position: { ...p, dimension: "overworld" },
      droppedItem: { name: "glass", count: 1 },
    }),
  );
  const v = {
    ...view,
    perception: { ...view.perception, nearbyDroppedItems: { entities } },
  } as unknown as PlayerBodyObservation;
  const room = new ControlRoom(store, world, agent);
  expect(room.provision(v, () => false)?.op).toEqual({
    kind: "collect_item",
    entityId: 3,
  });
  expect(room.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({
      area: "回収",
      detail: "死亡地点の水没品を見送り",
      count: 2,
    }),
  );
  expect(v.perception.nearbyDroppedItems?.entities).toHaveLength(3);
  loss.at -= 300000;
  store.writeRoom(state);
  expect(
    new ControlRoom(store, world, agent).provision(v, () => false)?.op,
  ).toEqual({ kind: "collect_item", entityId: 1 });
});

it.each(["raw_iron", "iron_chestplate", "unrelated"] as const)(
  "checks reclaimed %s before descending for ore when pursuit breaks sight",
  (cargo) => {
    const { store, agent, world, blocks } = setup();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    const home = { ...origin, x: -15 };
    const ore = { ...origin, x: 8, y: 66 };
    for (const x of [7, 8]) blocks.set(key({ ...ore, x, y: 65 }), "stone");
    blocks.set(key(ore), "iron_ore");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home },
        losses: [
          {
            dimension: "overworld",
            site: ore,
            at: Date.now() - 20000,
            failed: false,
            carried: [cargo === "raw_iron" ? cargo : "iron_chestplate"],
          },
        ],
      }),
    );
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          stock: { raw_iron: cargo === "raw_iron" ? 17 : 0, stone_pickaxe: 1 },
        }),
        ironSites: () => [ore],
      },
      agent,
    );
    const clear = {
      ...view,
      self: {
        ...view.self,
        health: 20,
        position: origin,
        equipment: {
          hand: { name: "stone_pickaxe", durability: 50 },
          torso:
            cargo === "iron_chestplate"
              ? { name: "iron_chestplate" }
              : undefined,
        },
      },
      perception: {
        ...view.perception,
        nearbyHostiles: { entities: [] },
        blocks: [
          { name: "iron_ore", position: { ...ore, dimension: "overworld" } },
        ],
      },
    } as unknown as PlayerBodyObservation;
    const plan = () => room.provision(clear, () => false, "preview");
    expect(plan()?.op).toMatchObject({ kind: "move_to", position: { x: 8.5 } });
    room.noteContestedLoss({
      ...clear,
      perception: {
        ...clear.perception,
        nearbyHostiles: {
          entities: [
            {
              distance: 4,
              health: 20,
              position: { ...ore, dimension: "overworld" },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation);
    clock.mockReturnValue(Date.now() + 1000);
    if (cargo === "unrelated") {
      expect(plan()?.op).toMatchObject({
        kind: "move_to",
        position: { x: 8.5 },
      });
      return;
    }
    expect(plan()).toMatchObject({
      retreat: true,
      op: { kind: "move_to", position: { x: -14.5 } },
    });
    clock.mockReturnValue(Date.now() + 5600);
    expect(plan()?.op).toMatchObject({ kind: "move_to", position: { x: 8.5 } });
  },
);

it("steps out of irrigation only for a partial view of the tended field", async () => {
  const { store, world, blocks, state, agent } = setup();
  const s = state(),
    dimension = "overworld";
  const plots = [-1, -2].flatMap((x) => [1, 2].map((z) => ({ x, y: 70, z })));
  const plants = plots.map((p) => ({ ...p, y: 71 }));
  const [anchor, second] = plots,
    [first] = plants;
  if (!anchor || !second || !first) throw Error();
  s.landmarks = { home: origin };
  s.garden = { dimension, anchor, plots };
  s.provisionUntil = Date.now() + 900000;
  blocks.set(key(origin), "water");
  plots.forEach((p) => {
    blocks.set(key(p), "farmland");
    blocks.set(key({ ...p, y: 71 }), "wheat");
  });
  let ripe = false,
    visible = plants.slice(0, 2),
    reachable = true;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70.6, z: 0.5 },
      food: 17,
      stock: {
        wheat: 2,
        wheat_seeds: 5,
        stone_pickaxe: 1,
        torch: 8,
        wooden_hoe: 1,
      },
    }),
    foodCrops: () => visible,
    cropAge: (p: Point) => (ripe && p === first ? 7 : 5),
    safeApproach: () => reachable,
  };
  const wet = { ...view, self: { ...view.self, inWater: true } };
  const room = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent);
  };
  const next = (v = wet) => room().provision(v, () => false);
  const inspect = { kind: "move_to", position: { x: -0.5, y: 71, z: 1.5 } };
  const run = room(),
    step = run.provision(wet, () => false);
  expect(step?.op).toMatchObject(inspect);
  if (!step) throw Error();
  await run.supply(
    step,
    async () => null,
    () => true,
  );
  expect(run.provision(wet, () => false)?.phase).not.toBe(step.phase);
  expect(
    next({ ...wet, self: { ...wet.self, inWater: false } })?.phase,
  ).not.toBe(step.phase);
  visible = plants;
  expect(next()?.phase).not.toBe(step.phase);
  visible = plants.slice(0, 2);
  reachable = false;
  expect(next()?.phase).not.toBe(step.phase);
  reachable = true;
  s.zones = [{ dimension, kind: "protect", id: 1, a: second, b: first }];
  expect(next()?.phase).not.toBe(step.phase);
  s.zones = [];
  s.locks = ["move_to"];
  expect(next()?.phase).not.toBe(step.phase);
  s.locks = [];
  ripe = true;
  expect(next()?.op).toMatchObject({ kind: "dig", position: first });
});

it.each([
  ["iron_sword", 2.67, 7, 0, true],
  ["iron_sword", 4, 3, 0, false],
  ["iron_sword", 6, 17, 0, false],
  ["iron_chestplate", 4, 5, 3, true],
  ["stone_pickaxe", 4, 14, 0, true],
  ["shield", 4, 8, 0, true],
  ["bread", 4, 12, 0, false],
] as const)(
  "checks the trip to %s even outside the recovery area at health %s, distance %s, rise %s",
  (name, health, x, rise, defer) => {
    const { world, store, agent } = setup();
    const point = { ...origin, x, y: origin.y + rise, dimension: "overworld" };
    const observed = {
      ...view,
      self: { ...view.self, position: origin, health, food: 15 },
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 5,
              distance: Math.hypot(x, rise),
              position: point,
              droppedItem: { name, count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          health,
          food: 15,
          stock: { stone_sword: 1 },
        }),
      },
      agent,
    );
    expect(room.atLoss(point, "overworld")).toBe(false);
    const op = room.provision(observed, () => false)?.op;
    if (defer) expect(op?.kind).not.toBe("collect_item");
    else if (name === "iron_sword")
      expect(op).toMatchObject({ kind: "collect_item", entityId: 5 });
    expect(room.contestedPickup(observed, point, name)).toBe(defer);
  },
);

it.each(["contact", "cancel", "gone", "other", "expired", "realm"] as const)(
  "keeps the loaded return and redirects only a live travel contact (%s)",
  async (mode) => {
    const { store, world, state, agent } = setup();
    const s = state();
    const home = { ...origin, x: 30 },
      position = { ...origin, x: 0.5, z: 0.5 };
    s.landmarks = { home: { ...home, y: 88 } };
    const chest = { ...home, z: 1 },
      table = { ...home, z: -1 };
    s.relay = {
      dimension: "overworld",
      work: home,
      entry: { ...home, x: 29 },
      chest,
      crafting_table: table,
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    store.writeRoom(s);
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        stock: { birch_log: 4 },
      }),
      block: (p: Point) =>
        key(p) === key(chest)
          ? "chest"
          : key(p) === key(table)
            ? "crafting_table"
            : p.y === 69
              ? "stone"
              : "air",
    };
    const room = new ControlRoom(store, w, agent);
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    onTestFinished(() => {
      clock.mockRestore();
    });
    await room.supply(
      { ...move(origin, "採木"), timber: origin },
      async () => null,
      () => true,
    );
    expect(room.provisionDue).toBe(false);
    expect(room.provision(view, () => false)).toBeUndefined();
    clock.mockReturnValue(start + 1000);
    expect(room.provisionDue).toBe(true);
    const first = room.provision(view, () => false);
    if (!first?.timberReturn || first.op?.kind !== "move_to")
      throw Error("missing return");
    let active = true;
    await room.supply(
      first,
      async () => {
        active = false;
        return null;
      },
      () => active,
      () => (mode === "cancel" ? false : { id: 2 }),
    );
    const next = contactView();
    if (mode === "expired") clock.mockReturnValue(Date.now() + 16000);
    const retry = room.provision(
      mode === "gone"
        ? view
        : mode === "other"
          ? contactView(3)
          : mode === "realm"
            ? contactView(2, "nether")
            : next,
      () => false,
    );
    if (mode === "contact") {
      expect(retry?.contactExit).toBe(2);
      expect(retry?.timberReturn).toBeUndefined();
      expect(retry?.op).not.toEqual(first.op);
      expect(room.provision(view, () => false)?.timberReturn).toEqual(origin);
    } else {
      expect(retry?.contactExit).toBeUndefined();
      expect(retry?.timberReturn).toEqual(origin);
    }
  },
);

function contactView(id = 2, dimension = "overworld") {
  const mob = {
    id,
    name: "creeper",
    health: 20,
    kind: "mob",
    isPlayer: false,
    position: { ...origin, x: 4.5, z: 0.5, dimension },
    distance: 4,
  };
  return {
    ...view,
    perception: {
      ...view.perception,
      nearbyHostiles: {
        source: "client_received_unoccluded_nearby_hostiles",
        entities: [mob],
      },
    },
  } as unknown as PlayerBodyObservation;
}

it("uses only connected permitted ground when a relay path crosses the same mob", () => {
  const { world, state } = setup();
  const s = state(),
    dimension = "overworld";
  const at = { ...origin, x: 0.5, z: 0.5 },
    work = { ...origin, x: 28 };
  const contact = { id: 2, at, dimension, until: Date.now() + 15000 };
  const route = {
    ...move(work, "前線へ"),
    survey: work,
    gallery: true as const,
    relayEntry: work,
    returning: false,
  };
  const w = {
    ...world,
    block: (p: Point) => (p.y === 69 && p.x === 0 ? "stone" : "air"),
  };
  const c = { ...world.context(), position: at };
  const redirect = () =>
    avoidContact(contact, route, w, s, c, contactView(), () => false);
  const barrier = (z: number) => ({ x: 0, y: 70, z });
  s.zones = [
    { dimension, kind: "protect", id: 1, a: barrier(1), b: barrier(1) },
  ];
  const step = redirect();
  expect(step.contactExit).toBe(2);
  if (step.op?.kind !== "move_to") throw Error();
  expect(step.op.position.z).toBeLessThan(0);
  s.locks = ["move_to"];
  expect(redirect()).toBe(route);
  s.locks = [];
  s.zones.push({
    dimension,
    kind: "deny",
    id: 2,
    a: barrier(-1),
    b: barrier(-1),
  });
  expect(redirect()).toBe(route);
  s.zones = [];
  expect(avoidContact(contact, route, w, s, c, contactView(), () => true)).toBe(
    route,
  );
  const away = move({ ...origin, x: -10 }, "離脱");
  expect(avoidContact(contact, away, w, s, c, contactView(), () => false)).toBe(
    away,
  );
});
