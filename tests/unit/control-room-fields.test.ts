import { standingCell } from "../../src/control/gallery.js";
import { it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import {
  origin,
  target,
  view,
  setup,
  fieldRequest,
} from "./control-room-fixture.js";

it("collects dropped bones, crafts, equips and applies meal only until the observed plant matures", async () => {
  const { world, store, agent, add, blocks } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  await add({ ...fieldRequest, target: plot });
  let age = 2;
  const stock: Record<string, number> = {};
  const farm = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      cropAge: () => age,
      recipe: () => ({
        input: { bone: 1 },
        count: 3,
        missing: stock.bone ? 0 : 1,
        table: false,
      }),
    },
    agent,
  );
  const job = farm.ready();
  if (!job) throw Error();
  let held = false;
  const ops: string[] = [];
  const drop = {
    id: 33,
    position: { ...target, dimension: "overworld" },
    distance: 2,
    droppedItem: { name: "bone", count: 1 },
  };
  const run = async () => {
    job.next = 0;
    const v = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: { entities: [drop] },
      },
      self: {
        ...view.self,
        equipment: { hand: held ? { name: "bone_meal" } : null },
      },
    } as unknown as PlayerBodyObservation;
    await farm.run(
      job,
      v,
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "collect_item") stock.bone = 1;
        if (op.kind === "craft") {
          stock.bone = 0;
          stock.bone_meal = 3;
        }
        if (op.kind === "equip") held = true;
        if (op.kind === "use") {
          expect(op.target).toEqual({ kind: "block", position: target });
          age = 7;
        }
        return v;
      },
      () => true,
    );
  };
  for (let i = 0; i < 4; i++) await run();
  expect(job.status).not.toBe("done");
  await run();
  expect(job.status).toBe("done");
  expect(ops).toEqual(["collect_item", "craft", "equip", "use"]);
});

it("keeps growth pending across restarts, releases the body, verifies actual age and respects protected plots", async () => {
  const { world, store, add, agent, blocks, room, run } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  await add({ ...fieldRequest, target: plot });
  await run();
  expect(room.ready()).toBeUndefined();
  const saved = roomSchema.parse(store.readRoom());
  const first = saved.jobs[0];
  if (!first) throw Error();
  expect(first.field?.sown).toEqual([0]);
  first.next = 0;
  store.writeRoom(saved);
  let age = 6;
  const restored = new ControlRoom(
    store,
    { ...world, cropAge: () => age },
    agent,
  );
  const j = restored.ready();
  if (!j) throw Error();
  const exec = vi.fn();
  await restored.run(j, view, exec, () => true);
  expect(j.status).toBe("queued");
  expect(restored.progress()?.phase).toContain("生育段階 6 / 7");
  age = 7;
  j.next = 0;
  await restored.run(j, view, exec, () => true);
  expect(j.status).toBe("done");
  expect(j.field?.ageSum).toBe(7);
  expect(roomSchema.parse(store.readRoom()).jobs[0]?.field?.ageSum).toBe(7);
  expect(exec).not.toHaveBeenCalled();
  const s = setup();
  s.blocks.set(key(plot), "dirt");
  await s.send({ op: "zone", zone: { kind: "protect", a: plot, b: plot } });
  await s.add({ ...fieldRequest, target: plot });
  await s.run();
  expect(s.state().jobs[0]?.status).toBe("waiting");
});

it("reports the growing task ahead of older unanswered high-priority controls", async () => {
  const { world, store, agent, add, blocks, operator } = setup();
  const plot = { ...target, y: 69 };
  const ctx = world.context();
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  await add({ kind: "move", target }, { when: "now" }, 100);
  await add({ ...fieldRequest, target: plot });
  const db = roomSchema.parse(store.readRoom());
  const past = db.jobs[1];
  if (!past) throw Error();
  past.intent = { kind: "control", key: "forward" };
  past.status = "waiting";
  store.writeRoom(db);
  const active = new ControlRoom(
    store,
    { ...world, context: () => ctx, cropAge: () => 3 },
    agent,
  );
  const j = active.ready();
  if (!j) throw Error();
  await active.run(j, view, vi.fn(), () => true);
  expect(active.progress()?.id).toBe(j.id);
  expect(await active.gameRequest("作業状況", operator)).toContain(
    "生育段階 3 / 7",
  );
  expect(await active.gameRequest("そのまま進めて", operator)).toContain(
    "#" + String(j.id),
  );
});

it("checks base storage for fertilizer, limits the withdrawal and keeps growing after a failed use", async () => {
  const { world, store, agent, add, blocks } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  blocks.set(key(origin), "chest");
  await add({ ...fieldRequest, target: plot });
  let held = 0,
    inChest = 8;
  const room = new ControlRoom(
    store,
    {
      ...world,
      cropAge: () => 2,
      baseChests: () => [origin],
      context: () => ({ ...world.context(), stock: { bone_meal: held } }),
    },
    agent,
  );
  const j = room.ready();
  if (!j) throw Error();
  let hand = false;
  const ops: string[] = [];
  const observation = (open: boolean) =>
    ({
      ...view,
      self: {
        ...view.self,
        equipment: { hand: hand ? { name: "bone_meal" } : null },
      },
      window: open
        ? {
            type: "chest",
            inventoryStart: 27,
            inventoryEnd: 63,
            id: 1,
            slots: [
              { name: "bone_meal", count: inChest },
              ...Array<null>(62).fill(null),
            ],
          }
        : null,
    }) as unknown as PlayerBodyObservation;
  for (let i = 0; i < 4; i++) {
    j.next = 0;
    await room.run(
      j,
      observation(false),
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "window_transfer") {
          held += op.count;
          inChest -= op.count;
        }
        if (op.kind === "equip") hand = true;
        if (op.kind === "use") return null;
        return observation(
          op.kind === "open_window" || op.kind === "window_transfer",
        );
      },
      () => true,
    );
  }
  expect(ops).toEqual([
    "open_window",
    "window_close",
    "open_window",
    "window_transfer",
    "window_close",
    "equip",
    "use",
  ]);
  expect(inChest).toBe(5);
  expect(j.phase).toContain("自然成長");
  expect(j.status).toBe("queued");
  expect(j.tries).toBe(0);
});

it("requires container-side stock evidence, closes the window and does not deposit twice", async () => {
  const { world, store, add, agent, blocks, send } = setup();
  const plot = { ...target, y: 69 };
  await send({ op: "zone", zone: { kind: "supply", a: origin, b: origin } });
  await add({ ...fieldRequest, target: plot, finish: "harvest", store: true });
  blocks.set(key(plot), "farmland");
  blocks.set(key(target), "wheat");
  blocks.set(key(origin), "chest");
  let wheat = 0;
  const active = new ControlRoom(
    store,
    {
      ...world,
      cropAge: () => 7,
      context: () => ({ ...world.context(), stock: { wheat } }),
    },
    agent,
  );
  const j = active.ready();
  if (!j) throw Error();
  const operations: string[] = [];
  const execute: Parameters<ControlRoom["run"]>[2] = async (op) => {
    operations.push(op.kind);
    if (op.kind === "dig") {
      blocks.set(key(target), "air");
      wheat++;
    }
    if (op.kind === "window_transfer") wheat--;
    return {
      ...view,
      window: {
        id: 1,
        type: "minecraft:generic_9x3",
        inventoryStart: 27,
        inventoryEnd: 63,
        selectedItem: null,
        slots: Array.from({ length: 63 }, (_, i) =>
          i === 0 && !wheat ? { name: "wheat", count: 1 } : null,
        ),
      },
    } as unknown as PlayerBodyObservation;
  };
  for (let i = 0; i < 3; i++) await active.run(j, view, execute, () => true);
  expect(j.status).toBe("done");
  expect(operations).toEqual([
    "dig",
    "open_window",
    "window_transfer",
    "window_close",
  ]);
  expect(j.field?.deposited).toBe(1);
  const snapshot = roomSchema.parse(store.readRoom()).storageMemory?.[0];
  expect(snapshot?.stock).toEqual({ wheat: 1 });
  expect(snapshot?.space).toMatchObject({
    bread: 26 * 64,
    torch: 26 * 64,
    stick: 26 * 64,
    charcoal: 26 * 64,
    coal: 26 * 64,
  });
});

it("makes hoe materials from available tree species instead of demanding the first recipe", async () => {
  const { store, agent, add, world, blocks } = setup();
  const plot = { ...target, y: 69 };
  blocks.set(key(plot), "dirt");
  blocks.set(key(origin), "birch_log");
  blocks.set(key({ ...origin, y: 69 }), "dirt");
  blocks.set(key({ ...origin, y: 71 }), "birch_log");
  blocks.set(key({ ...origin, y: 72 }), "birch_leaves");
  const stock: Record<string, number> = { wheat_seeds: 1 };
  const materials: Record<string, string> = {
    wooden_hoe: "cherry_planks",
    cherry_planks: "cherry_log",
    birch_planks: "birch_log",
  };
  await add({ ...fieldRequest, target: plot });
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      recipe: (item) => {
        const k = materials[item];
        if (!k) return;
        return {
          input: { [k]: 1 },
          missing: stock[k] ? 0 : 1,
          count: item.endsWith("_planks") ? 4 : 1,
          table: false,
        };
      },
    },
    agent,
  );
  const job = room.ready();
  if (!job) throw Error();
  const execute: Parameters<ControlRoom["run"]>[2] = async (
    op,
    _,
    expected,
  ) => {
    if (op.kind === "dig") {
      expect(expected).toBe("birch_log");
      blocks.set(key(op.position), "air");
      stock.birch_log = 1;
    } else if (op.kind === "craft") {
      expect(op.item).toBe("birch_planks");
      stock.birch_planks = 4;
    }
    return view;
  };
  await room.run(job, view, execute, () => true);
  await room.run(job, view, execute, () => true);
  expect(world.block({ ...origin, y: 71 })).toBe("air");
  await room.run(job, view, execute, () => true);
  expect(stock.birch_planks).toBe(4);
});

it("limits unsuccessful gathering across different targets and successful walks, even after restarting", async () => {
  const { add, world, store, agent, blocks, room } = setup();
  const plot = { ...origin, y: 69 };
  blocks.set(key(plot), "dirt");
  for (const x of [1, 6, 11, 16, 30])
    blocks.set(key({ ...origin, x }), "short_grass");
  await add({ ...fieldRequest, target: plot });
  let position = origin;
  const attempts: number[] = [];
  const execute: Parameters<ControlRoom["run"]>[2] = async (op) => {
    if (op.kind === "move_to") {
      position = op.position;
      return view;
    }
    if (op.kind === "dig") attempts.push(op.position.x);
    return null;
  };
  const j = room.ready();
  if (!j) throw Error();
  await room.run(j, view, execute, () => true);
  const active = new ControlRoom(
    store,
    { ...world, context: () => ({ ...world.context(), position }) },
    agent,
  );
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    for (let n = 0; n < 6; n++) {
      now += 1000;
      const job = active.ready();
      if (!job) break;
      await active.run(job, view, execute, () => true);
    }
  } finally {
    clock.mockRestore();
  }
  const saved = roomSchema.parse(store.readRoom());
  expect(attempts).toEqual([1, 6, 11]);
  expect(saved.jobs[0]?.status).toBe("waiting");
  expect(saved.messages.filter((m) => m.topic === "question")).toHaveLength(1);
  expect(saved.jobs[0]?.phase).toContain("採取制限");
});

it("tries a different safe stance once after failed tilling and never mistakes walking for progress", async () => {
  const { add, send, blocks, store, agent, world } = setup();
  const plot = { ...target, y: 69 };
  for (const x of [1, 2, 3]) blocks.set(key({ ...plot, x }), "dirt");
  const banned = { ...plot, x: 1 };
  await send({ op: "zone", zone: { kind: "protect", a: banned, b: banned } });
  await add({ ...fieldRequest, target: plot });
  const equipped: PlayerBodyObservation = {
    ...view,
    self: {
      ...view.self,
      equipment: {
        ...view.self.equipment,
        hand: {
          name: "wooden_hoe",
          slot: 36,
          itemId: 1,
          count: 1,
          metadata: 0,
          durability: 59,
          maxDurability: 59,
          customName: null,
          enchantments: [],
        },
      },
    },
  };
  let position = origin;
  const observed = {
    ...world,
    context: () => ({
      ...world.context(),
      position,
      stock: { wooden_hoe: 1, wheat_seeds: 1 },
    }),
  };
  const actions: string[] = [];
  const run: Parameters<ControlRoom["run"]>[2] = async (op) => {
    actions.push(op.kind);
    if (op.kind !== "move_to") return null;
    expect(op.position).toEqual({ x: 3.5, y: 70, z: 0.5 });
    position = op.position;
    return equipped;
  };
  for (let n = 0; n < 5; n++) {
    const saved = roomSchema.parse(store.readRoom());
    if (!saved.jobs[0]) throw Error();
    saved.jobs[0].next = 0;
    store.writeRoom(saved);
    const room = new ControlRoom(store, observed, agent);
    const current = room.ready();
    if (!current) throw Error();
    await room.run(current, equipped, run, () => true);
  }
  expect(actions).toEqual(["use", "move_to", "use", "use", "use"]);
  expect(roomSchema.parse(store.readRoom()).jobs[0]?.status).toBe("waiting");
});

it("uses dropped bone meal for recovery only after checking ready food and ripe wheat", () => {
  const { blocks, store, world, agent, state } = setup();
  const s = state();
  s.landmarks = { home: { ...origin, x: -12 } };
  const ripe = { ...target, z: 1 };
  const soil = { ...target, y: 69 };
  for (const p of [target, ripe]) {
    blocks.set(key(p), "wheat");
    blocks.set(key({ ...p, y: 69 }), "farmland");
  }
  const stock: Record<string, number> = { wheat: 2 };
  const item = {
    id: 35,
    distance: 3,
    position: { ...origin, x: 3, dimension: "overworld" },
    droppedItem: { name: "bone_meal", count: 1 },
  };
  const collect = { kind: "collect_item", entityId: item.id };
  let mature = false,
    age: number | null = 6;
  const w = {
    ...world,
    context: () => ({ ...world.context(), health: 7, food: 16, stock }),
    foodCrops: () => (mature ? [target, ripe] : [target]),
    cropAge: (p: Point) => (p.z === 1 ? 7 : age),
  };
  const plan = (drops = [item], held = false) => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(
      {
        ...view,
        self: {
          ...view.self,
          equipment: { hand: held ? { name: "bone_meal" } : null },
        },
        perception: {
          ...view.perception,
          nearbyDroppedItems: { entities: drops },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
      "preview",
    )?.op;
  };
  expect(plan()).toEqual(collect);
  expect(
    plan([item, { ...item, id: 36, droppedItem: { name: "bread", count: 1 } }]),
  ).toEqual({ ...collect, entityId: 36 });
  mature = true;
  expect(plan()).toEqual({ kind: "dig", position: ripe });
  mature = false;
  age = 7;
  expect(plan()).toEqual({ kind: "dig", position: target });
  age = null;
  expect(plan()).not.toEqual(collect);
  age = 6;
  stock.bread = 1;
  expect(plan()).not.toEqual(collect);
  delete stock.bread;
  expect(
    plan([{ ...item, distance: 21, position: { ...item.position, x: 21 } }]),
  ).not.toEqual(collect);
  expect(
    plan([
      { ...item, position: { ...item.position, dimension: "the_nether" } },
    ]),
  ).not.toEqual(collect);
  for (const point of [target, soil, { ...origin, x: 3 }]) {
    s.zones = [
      { id: 1, dimension: "overworld", kind: "protect", a: point, b: point },
    ];
    expect(plan()).not.toEqual(collect);
  }
  s.zones = [];
  for (const lock of ["use", "equip", "move_to", "dig", "place"] as const) {
    s.locks = [lock];
    expect(plan(), lock).not.toEqual(collect);
  }
  stock.bone_meal = 1;
  s.locks = ["use"];
  expect(plan()?.kind).not.toBe("equip");
  s.locks = [];
  expect(plan()).toMatchObject({ kind: "equip", item: "bone_meal" });
  expect(plan([], true)).toEqual({
    kind: "use",
    target: { kind: "block", position: target },
  });
});

it("prefers mature wheat, replants after harvest across restarts and skips protected crops", async () => {
  const { blocks, store, world, agent, send } = setup();
  blocks.set(key(target), "wheat");
  blocks.set(key({ ...target, y: 69 }), "farmland");
  const stock: Record<string, number> = {};
  let age = 6;
  const w = {
    ...world,
    foodCrops: () => [target],
    cropAge: () => age,
    context: () => ({ ...world.context(), stock }),
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op?.kind).not.toBe("dig");
  age = 7;
  const room = new ControlRoom(store, w, agent),
    harvest = room.provision(view, () => false);
  expect(harvest?.op).toEqual({ kind: "dig", position: target });
  if (!harvest) throw Error();
  await room.supply(
    harvest,
    async () => {
      blocks.set(key(target), "air");
      stock.wheat_seeds = 1;
      stock.wheat = 1;
      return view;
    },
    () => true,
  );
  expect(next()?.op).toMatchObject({
    kind: "place",
    position: target,
    item: "wheat_seeds",
  });
  blocks.set(key(target), "wheat");
  await send({ op: "zone", zone: { kind: "protect", a: target, b: target } });
  expect(next()?.op?.kind).not.toBe("dig");
});

it("uses a completed wheat plot as a destination only, with an observation and a revisit delay", async () => {
  const { store, state, world, agent, add } = setup();
  await add(fieldRequest);
  const s = state(),
    j = s.jobs[0];
  if (!j) throw Error("missing field");
  const soil = { ...origin, x: 39, y: 69 };
  j.status = "done";
  j.field = {
    plots: [soil],
    stage: "replant",
    sown: [0],
    harvested: [0],
    baseline: 0,
    check: 0,
  };
  store.writeRoom(s);
  let clear = false;
  const w = { ...world, foodCrops: () => [], safeApproach: () => clear };
  const room = () => new ControlRoom(store, w, agent);
  const next = (r = room()) => r.provision(view, () => false);
  expect(next()?.op?.kind).toBe("move_to");
  clear = true;
  const r = room(),
    visit = next(r);
  expect(visit?.op).toMatchObject({
    kind: "move_to",
    position: { x: 39.5, y: 70 },
  });
  if (!visit) throw Error();
  await r.supply(
    visit,
    async () => view,
    () => true,
  );
  expect(next(r)?.op).toBeUndefined();
  s.zones = [
    { id: 1, a: soil, b: soil, kind: "protect", dimension: "overworld" },
  ];
  store.writeRoom(s);
  expect(next()?.op).toBeUndefined();
});

it("harvests a ripe neighbour, yields to a different mission, then resumes the unfinished row", async () => {
  const { store, blocks, agent, add, world } = setup();
  const p = { ...target, y: 69 },
    q = { ...p, z: 1 };
  for (const plot of [p, q]) {
    blocks.set(key(plot), "farmland");
    blocks.set(key({ ...plot, y: 70 }), "wheat");
  }
  await add({ ...fieldRequest, target: p, count: 2, finish: "replant" });
  await add({ kind: "look", target }, { when: "now" }, 10);
  let ripe = false;
  const stock = { wheat: 0, wheat_seeds: 2 };
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock }),
    cropAge: (at: Point) => (at.z === 0 && !ripe ? 2 : 7),
  };
  const room = new ControlRoom(store, w, agent);
  const job = room.ready();
  if (!job) throw Error();
  const exec: Parameters<ControlRoom["run"]>[2] = async (op) => {
    if (op.kind === "dig") {
      blocks.set(key(op.position), "air");
      stock.wheat++;
    } else if (op.kind === "place") {
      blocks.set(key(op.position), "wheat");
      stock.wheat_seeds--;
    }
    return view;
  };
  await room.run(job, view, exec, () => true);
  expect(job.field?.harvested).toEqual([1]);
  await room.run(job, view, exec, () => true);
  await room.run(job, view, exec, () => true);
  expect(job.status).toBe("queued");
  expect(room.ready()?.intent.kind).toBe("look");
  const other = room.ready();
  if (!other) throw Error();
  await room.run(other, view, exec, () => true);
  expect(room.ready()).toBeUndefined();
  ripe = true;
  const saved = roomSchema.parse(store.readRoom());
  const savedJob = saved.jobs.find((j) => j.id === job.id);
  if (!savedJob) throw Error();
  savedJob.next = 0;
  store.writeRoom(saved);
  const resumed = new ControlRoom(store, w, agent);
  for (let n = 0; n < 3; n++) {
    const next = resumed.ready();
    if (!next) throw Error();
    await resumed.run(next, view, exec, () => true);
  }
  expect(stock).toEqual({ wheat: 2, wheat_seeds: 0 });
  expect(
    roomSchema.parse(store.readRoom()).jobs.every((j) => j.status === "done"),
  ).toBe(true);
});

it("does not commute to a locked, protected or cooling plot and resumes after the retry interval", async () => {
  const { store, world, blocks, agent, state } = setup();
  const plot = { x: 18, y: 72, z: 0 };
  const soil = { ...plot, y: 71 };
  const bank = { ...plot, x: 17 };
  blocks.set(key(soil), "farmland");
  blocks.set(key({ ...bank, y: 71 }), "dirt");
  const dimension = "overworld";
  let position = origin;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position,
      stock: { wheat_seeds: 1, iron_pickaxe: 1 },
    }),
  };
  const plan = () => new ControlRoom(store, w, agent);
  const ore = { x: 1, y: 70, z: 1 };
  blocks.set(key(ore), "iron_ore");
  const sight = {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "iron_pickaxe", durability: 100 } },
    },
    perception: {
      ...view.perception,
      blocks: [{ name: "iron_ore", position: { ...ore, dimension } }],
    },
  } as unknown as PlayerBodyObservation;
  const next = (room = plan()) =>
    room.provision(position === origin ? sight : view, () => false);
  const s = state();
  s.replant = { position: plot, dimension };
  s.locks = ["place"];
  store.writeRoom(s);
  expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  s.locks = [];
  for (const a of [plot, soil]) {
    s.zones = [{ id: 1, dimension, kind: "protect", a, b: a }];
    store.writeRoom(s);
    expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  }
  s.zones = [];
  store.writeRoom(s);
  const leg = {
    kind: "move_to",
    position: { x: 17.5, y: 72, z: 0.5 },
    range: 0.65,
  };
  expect(next()?.op).toMatchObject(leg);
  position = { ...bank, y: 70 };
  expect(next()?.op).toMatchObject(leg);
  position = bank;
  for (let i = 0; i < 2; i++) {
    const room = plan();
    const sow = next(room);
    expect(sow?.op).toMatchObject({
      kind: "place",
      item: "wheat_seeds",
      position: plot,
    });
    if (!sow) throw Error();
    await room.supply(
      sow,
      async () => null,
      () => true,
    );
  }
  position = origin;
  for (let i = 0; i < 3; i++)
    expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  const saved = state();
  expect(saved.replant?.position).toEqual(plot);
  const miss = saved.workMisses?.find((m) => m.count === 2);
  if (!miss) throw Error();
  miss.at -= 301000;
  store.writeRoom(saved);
  expect(next()?.op).toMatchObject(leg);
});

it("resumes food work after losing seeds without losing either unplanted cell on restart", async () => {
  const { store, world, agent, state } = setup();
  const empty = { ...origin, x: 48 };
  const ripe = { ...empty, z: 1 };
  const anchor = { ...empty, y: 69 };
  const s = state();
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  s.replant = { dimension: "overworld", position: empty };
  store.writeRoom(s);
  const planted = new Set([key(ripe)]);
  let x = 0,
    seeds = 0,
    safe = true,
    tick = 400;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x },
      tick,
      health: 9.5,
      food: 17,
      stock: { wheat_seeds: seeds, stone_hoe: 1, rotten_flesh: 1 },
    }),
    block: (p: Point) =>
      p.y === 69
        ? p.x === 48
          ? "farmland"
          : "grass_block"
        : planted.has(key(p))
          ? "wheat"
          : "air",
    foodCrops: () => (x > 40 && planted.has(key(ripe)) ? [ripe] : []),
    safeApproach: (_p: Point, purpose?: string) => safe && purpose === "supply",
    cropAge: () => 7,
  };
  const room = () => new ControlRoom(store, w, agent);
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
  const next = (r = room()) => r.provision(observed, () => false);
  safe = false;
  expect(next()?.op?.kind).toBe("move_to");
  safe = true;
  tick = 15000;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  tick = 400;
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 22.5 } });
  x = 46;
  const r = room(),
    harvest = next(r);
  expect(harvest?.op).toEqual({ kind: "dig", position: ripe });
  if (!harvest) throw Error();
  await r.supply(
    harvest,
    async () => {
      planted.clear();
      seeds = 2;
      return view;
    },
    () => true,
  );
  for (const position of [empty, ripe]) {
    const after = room(),
      sow = next(after);
    expect(sow?.op).toMatchObject({
      kind: "place",
      position,
      item: "wheat_seeds",
    });
    if (!sow) throw Error();
    await after.supply(
      sow,
      async () => {
        planted.add(key(position));
        seeds--;
        return view;
      },
      () => true,
    );
  }
  expect(state().replant).toBeUndefined();
});

it.each([
  "lost",
  "converted",
  "converted arrival",
  "converted bank",
  "converted survivor",
  "converted unknown",
  "converted hidden crop",
  "converted soil",
  "converted meal",
  "converted locked",
  "walk",
  "walk across",
  "bank",
  "bank rotated",
  "bank gap",
  "bank blocked",
  "bank protected",
  "fed",
  "fed unknown",
  "fed survivor",
  "starter",
  "unsafe",
  "locked",
  "unknown",
  "survivor",
  "crop",
  "dry",
  "protected",
  "bread",
  "no soil",
])(
  "replans at a washed-out garden with an underground workshop (%s)",
  (mode) => {
    const { store, world, blocks, state, agent } = setup();
    const s = state(),
      dimension = "overworld",
      work = { x: 0, y: 18, z: 0 },
      water = { x: 5, y: 69, z: 0 },
      grass = { x: 1, y: 70, z: 0 };
    s.landmarks = { home: { ...origin, x: mode === "walk across" ? 26 : -6 } };
    s.relay = {
      dimension,
      work,
      entry: { ...work, x: -1 },
      crafting_table: { ...work, z: -1 },
      chest: { ...work, z: 1 },
      placed: ["crafting_table", "chest"],
      visits: 1,
    };
    blocks.set(key(s.relay.chest), "chest");
    blocks.set(key(s.relay.crafting_table), "crafting_table");
    s.smelting = {
      dimension,
      position: { ...work, x: 1 },
      ore: "birch_log",
      count: 2,
      check: Date.now() - 100,
    };
    blocks.set(key(s.smelting.position), "furnace");
    const anchor = { x: mode === "converted bank" ? -31 : 9, y: 69, z: 1 },
      other = { ...anchor, z: 2 };
    s.garden = {
      dimension,
      anchor,
      plots: [anchor, other, { ...anchor, x: 10 }, { ...other, x: 10 }],
    };
    blocks.set(key(anchor), "water");
    blocks.set(key(other), mode.endsWith("survivor") ? "farmland" : "air");
    if (mode.startsWith("converted")) {
      blocks.set(key(anchor), mode === "converted soil" ? "dirt" : "glass");
      blocks.set(key({ ...anchor, x: 10 }), "grass_block");
      if (mode === "converted hidden crop")
        blocks.set(key({ ...other, y: 70 }), "wheat");
      if (mode === "converted locked") s.locks.push("place");
    }
    if (mode !== "dry") blocks.set(key(water), "water");
    blocks.set(key(grass), "short_grass");
    blocks.set(key({ ...grass, y: 69 }), "grass_block");
    const narrow = mode.startsWith("bank");
    const plots = narrow
      ? [1, 2, 3, 4].map((i) =>
          mode === "bank rotated"
            ? { x: 4, y: 69, z: i - 1 }
            : { x: i + 1, y: 69, z: 1 },
        )
      : [2, 3].flatMap((x) => [0, 1].map((z) => ({ x, y: 69, z })));
    for (const p of plots)
      blocks.set(key(p), mode === "no soil" ? "dirt_path" : "grass_block");
    const middle = plots[1];
    if (!middle) throw Error("incomplete bank");
    if (mode === "bank gap") blocks.set(key(middle), "water");
    if (mode === "bank blocked") blocks.set(key({ ...middle, y: 71 }), "stone");
    if (mode === "bank protected")
      s.zones = [{ id: 1, dimension, kind: "protect", a: middle, b: middle }];
    if (mode === "starter") {
      s.garden = {
        dimension,
        anchor: { x: 2, y: 69, z: 0 },
        plots,
        starting: true,
      };
      blocks.set(key(s.garden.anchor), "farmland");
    }
    if (mode === "locked") s.locks = ["dig"];
    if (mode === "protected")
      s.zones = [{ id: 1, dimension, kind: "protect", a: grass, b: grass }];
    store.writeRoom(s);
    let position =
      mode === "converted arrival" ? { ...origin, x: -21 } : origin;
    let searches = 0;
    const room = new ControlRoom(
      store,
      {
        ...world,
        block: (p) =>
          mode.endsWith("unknown") && key(p) === key(other)
            ? null
            : world.block(p),
        context: () => ({
          ...world.context(),
          position,
          food: mode.startsWith("converted")
            ? 0
            : mode.startsWith("fed")
              ? 19
              : 16,
          health: mode.startsWith("converted") ? 1 : 20,
          stock: {
            stone_hoe: 1,
            bread: mode === "bread" || mode === "converted meal" ? 1 : 0,
            wheat_seeds:
              mode.startsWith("walk") || mode === "converted bank" ? 1 : 0,
          },
        }),
        safeApproach: () => mode !== "unsafe",
        seedGrass: () => [grass],
        fieldWater: () => {
          searches++;
          return position.x < 0 ? [] : [water];
        },
        foodCrops: () => (mode === "crop" ? [{ ...other, y: 70 }] : []),
      },
      agent,
    );
    if (mode === "converted arrival") {
      const at = Date.now(),
        clock = vi.spyOn(Date, "now").mockReturnValue(at);
      onTestFinished(() => clock.mockRestore());
      const first = room.provision(view, () => false, "preview");
      expect(first?.op?.kind).not.toBe("dig");
      expect(searches).toBe(1);
      clock.mockReturnValue(at + 6000);
      room.provision(view, () => false, "selection");
      expect(searches).toBe(1);
      position = origin;
      clock.mockReturnValue(at + 12000);
    }
    const step = room.provision(view, () => false);
    if (mode === "converted arrival") expect(searches).toBe(2);
    const cut = { kind: "dig", position: grass };
    if (
      [
        "lost",
        "starter",
        "bank",
        "bank rotated",
        "converted",
        "converted arrival",
      ].includes(mode)
    )
      expect(step?.op).toEqual(cut);
    else if (mode === "converted bank") {
      expect(step).toMatchObject({
        op: { kind: "move_to" },
        firstField: { starting: true },
      });
      position = { ...origin, x: 2 };
      const next = room.provision(view, () => false);
      expect(next).toMatchObject({
        op: { kind: "equip", item: "stone_hoe" },
        firstField: { starting: true },
      });
    } else if (mode.startsWith("walk"))
      expect(step).toMatchObject({
        op: { kind: "move_to" },
        firstField: { starting: true },
        garden: plots[0],
      });
    else expect(step?.op).not.toEqual(cut);
    if (mode.startsWith("fed")) expect(!!step?.visitField).toBe(mode !== "fed");
    expect(state().garden).toEqual(s.garden);
  },
);

it.each([20, 11])(
  "starts a riverside field without a farming order or a remembered crop at health %i",
  (health) => {
    const { store, world, blocks, state, agent } = setup();
    const s = state();
    const water = { ...origin, x: 5, y: 69 },
      grass = { ...origin, x: 1 };
    s.landmarks = { home: { ...origin, x: -6 } };
    blocks.set(key(water), "water");
    blocks.set(key(grass), "short_grass");
    blocks.set(key({ ...grass, y: 69 }), "grass_block");
    const plots: Point[] = [];
    for (const x of [2, 3])
      for (const z of [0, 1]) {
        const p = { x, y: 69, z };
        plots.push(p);
        blocks.set(key(p), "grass_block");
      }
    let position = origin;
    const stock = { stone_hoe: 1, wheat_seeds: 0 };
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        food: 10,
        health,
        stock,
      }),
      fieldWater: () => [water],
      seedGrass: () => [grass],
    };
    const next = (danger = false) => {
      store.writeRoom(s);
      return new ControlRoom(store, w, agent).provision(view, () => danger);
    };
    const first = plots[0];
    if (!first) throw Error("Missing first plot");
    const cut = { kind: "dig", position: grass };
    expect(next()?.op).toEqual(cut);
    s.landmarks = { home: { ...origin, x: -6, y: 87 } };
    expect(next()?.op).toEqual(cut);
    expect(store.readRoom()).not.toHaveProperty("garden");
    expect(next(true)?.op).not.toEqual(cut);
    s.locks = ["place"];
    expect(next()?.op).not.toEqual(cut);
    s.locks = [];
    blocks.set(key(water), "air");
    expect(next()?.op).not.toEqual(cut);
    blocks.set(key(water), "water");
    blocks.set(key(first), "dirt_path");
    expect(next()?.op).not.toEqual(cut);
    blocks.set(key(first), "grass_block");
    s.zones = [
      {
        kind: "protect",
        dimension: "overworld",
        a: { x: 2, y: 69, z: 0 },
        b: { x: 3, y: 70, z: 1 },
        id: 1,
      },
    ];
    expect(next()?.op).not.toEqual(cut);
    s.zones = [];
    stock.wheat_seeds = 1;
    expect(next()?.op).toMatchObject({ kind: "move_to", range: 1 });
    position = { ...origin, x: 1 };
    expect(next()?.op).toMatchObject({ kind: "equip", item: "stone_hoe" });
    // Reaching the bank beyond the return radius must not cancel tilling.
    position = { ...origin, x: 3 };
    expect(next()?.op).toMatchObject({ kind: "equip", item: "stone_hoe" });
    s.garden = { dimension: "overworld", anchor: first, plots };
    stock.wheat_seeds = 0;
    expect(next()?.op).not.toEqual(cut);
  },
);

it.each([true, false])(
  "harvests a ripe tended plot when stocked (pending patch %s) and collects after the last seed",
  async (pending) => {
    const { store, world, blocks, agent, state, add } = setup();
    const s = state();
    const soil = { x: 2, y: 69, z: 0 };
    const plant = { ...soil, y: 70 };
    const stock = {
      iron_sword: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      bread: 24,
      torch: 128,
      wheat_seeds: 1,
    };
    s.landmarks = { home: origin };
    s.garden = {
      anchor: soil,
      dimension: "overworld",
      plots: [0, 1, 2, 3].map((z) => ({ ...soil, z })),
    };
    if (pending)
      s.repairs.push({
        position: { ...origin, z: 3 },
        item: "bamboo_fence",
        evidence: "blast",
        at: Date.now() - 20000,
        dimension: "overworld",
      });
    blocks.set(key(soil), "farmland");
    blocks.set(key(plant), "wheat");
    blocks.set(key({ ...origin, y: 69, z: 3 }), "iron_block");
    let age = 7;
    const plan = (obs = view) => {
      const equipment = Object.fromEntries(
        [
          "iron_helmet",
          "iron_chestplate",
          "iron_leggings",
          "iron_boots",
          "shield",
        ].map((name, i) => [
          ["head", "torso", "legs", "feet", "off-hand"][i] ?? "off-hand",
          {
            name,
            slot: i === 4 ? 45 : 5 + i,
            itemId: i,
            count: 1,
            metadata: 0,
            durability: 100,
            maxDurability: 100,
            customName: null,
            enchantments: [],
          },
        ]),
      );
      obs = { ...obs, self: { ...obs.self, equipment } };
      store.writeRoom(s);
      return new ControlRoom(
        store,
        {
          ...world,
          context: () => ({ ...world.context(), stock }),
          cropAge: () => age,
        },
        agent,
      ).provision(obs, () => false);
    };
    expect(plan()?.op).toMatchObject({ kind: "dig", position: plant });
    age = 5;
    expect(plan()?.expectedBlock).not.toBe("wheat");
    age = 7;
    for (const lock of ["dig", "place", "move_to"] as const) {
      s.locks = [lock];
      expect(plan()?.expectedBlock).not.toBe("wheat");
    }
    s.locks = [];
    s.zones = [
      { id: 1, a: soil, b: soil, kind: "protect", dimension: "overworld" },
    ];
    expect(plan()?.expectedBlock).not.toBe("wheat");
    s.zones = [];
    stock.wheat_seeds = 0;
    expect(plan()?.expectedBlock).not.toBe("wheat");
    age = 0;
    const drops = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 22,
              position: { ...plant, dimension: "overworld" },
              distance: 2,
              droppedItem: { name: "wheat", count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    expect(plan(drops)?.op).toEqual({ kind: "collect_item", entityId: 22 });
    expect(plan()?.op?.kind).not.toBe("move_to");
    age = 7;
    stock.wheat_seeds = 1;
    await add({ kind: "supply", item: "cobblestone", count: 2 });
    s.jobs = state().jobs;
    expect(s.jobs).toHaveLength(1);
    expect(plan()).toBeUndefined();
  },
);

it("reacquires a distant garden in legs without a home or a claim about crop maturity", () => {
  const { store, world, agent, state } = setup();
  const s = state();
  const anchor = { x: 127, y: 69, z: 0 };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  store.writeRoom(s);
  const plan = (x: number, food = 13, bread = 0) =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position: { ...origin, x },
          health: 5,
          food,
          stock: { bread },
        }),
        block: (p) => (p.y === 69 ? "grass_block" : "air"),
        foodCrops: () => [],
      },
      agent,
    ).provision(view, () => false, "preview");
  for (const x of [0, 43, 86]) {
    const next = plan(x);
    expect(next).toMatchObject({ visitField: false, op: { kind: "move_to" } });
    if (next?.op?.kind !== "move_to") throw Error("Missing supply leg");
    expect(next.op.position.x - x).toBeGreaterThanOrEqual(5);
    expect(Math.floor(next.op.position.x) - x).toBeLessThanOrEqual(22);
  }
  expect(plan(112)).toMatchObject({
    visitField: true,
    op: { kind: "move_to", position: { x: 127.5 } },
  });
  expect(plan(0, 19)?.visitField).toBeUndefined();
  expect(plan(0, 13, 1)?.visitField).toBeUndefined();
  s.locks.push("move_to");
  store.writeRoom(s);
  expect(plan(0)?.visitField).toBeUndefined();
});

it.each(["bone", "bone_meal"])(
  "rechecks a visited field once after acquiring usable %s",
  async (item) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { store, world, agent, state, operator } = setup();
    const s = state(),
      anchor = { x: 16, y: 69, z: 0 };
    s.landmarks = { home: origin };
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    s.repairs.push({
      dimension: "overworld",
      position: { x: 2, y: 74, z: 1 },
      item: "cobblestone",
      evidence: "blast",
      at: Date.now(),
    });
    store.writeRoom(s);
    let x = 0;
    const stock: Record<string, number> = { wheat: 2 };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position: { ...origin, x },
          food: 13,
          health: 16,
          stock,
        }),
        block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
        foodCrops: () => [],
        safeApproach: () => true,
        recipe: (name) =>
          name === "bone_meal"
            ? {
                input: { bone: 1 },
                count: 3,
                missing: stock.bone ? 0 : 1,
                table: false,
              }
            : undefined,
      },
      agent,
    );
    const plan = () => room.provision(view, () => false);
    const visit = async () => {
      const action = plan();
      expect(action?.visitField).toBe(true);
      if (!action) throw Error();
      await room.supply(
        action,
        async () => {
          x = 15;
          return view;
        },
        () => true,
      );
      x = 0;
    };
    await visit();
    expect(plan()?.visitField).not.toBe(true);
    stock[item] = 1;
    const restrict = (locks: string[]) =>
      room.command(
        {
          command: { op: "mode", mode: "auto", locks },
          request: crypto.randomUUID(),
          dimension: "overworld",
        },
        operator,
      );
    for (const lock of [
      "use",
      "equip",
      "dig",
      "place",
      "move_to",
      ...(item === "bone" ? ["craft"] : []),
    ]) {
      await restrict([lock]);
      vi.advanceTimersByTime(6000);
      expect(room.provisionDue).toBe(true);
      expect(plan()?.visitField).not.toBe(true);
    }
    await restrict([]);
    vi.advanceTimersByTime(6000);
    expect(room.provision(view, () => false, "preview")?.visitField).toBe(true);
    await visit();
    expect(plan()?.visitField).not.toBe(true);
    expect(state().repairs).toHaveLength(1);
  },
);

it.each([
  "hurt",
  "undamaged",
  "contact",
  "starving",
  "death",
  "dimension",
  "reported",
  "disconnect",
])("rechecks an interrupted field approach (%s)", async (mode) => {
  const { store, world, agent, state } = setup();
  const start = Date.now(),
    clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => clock.mockRestore());
  const s = state(),
    anchor = { x: 16, y: 69, z: 0 };
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
  };
  store.writeRoom(s);
  let health = 15,
    dimension: "overworld" | "the_nether" = "overworld",
    current = true;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => {
        if (!current && mode === "disconnect") throw Error("disconnected");
        return {
          ...world.context(),
          dimension,
          position: origin,
          food: mode === "starving" ? 0 : 12,
          health,
          stock: { wheat: 2 },
        };
      },
      block: (p) => (p.y === 69 ? "grass_block" : "air"),
      foodCrops: () => [],
      safeApproach: () => true,
    },
    agent,
  );
  const next = () => room.provision(view, () => false);
  const first = next();
  if (!first?.visitField || first.op?.kind !== "move_to")
    throw Error("field not selected");
  await room.supply(
    first,
    async () => {
      current = false;
      if (mode !== "undamaged" && mode !== "contact")
        health = mode === "death" ? 0 : 11;
      if (mode === "dimension") dimension = "the_nether";
      return mode === "reported" ? view : null;
    },
    () => current,
    () => mode === "contact",
  );
  current = true;
  dimension = "overworld";
  health = 11;
  clock.mockReturnValue(start + 3000);
  const retry = next();
  if (mode === "hurt" || mode === "contact")
    expect(retry?.visitField).not.toBe(true);
  else expect(retry?.visitField).toBe(true);
  clock.mockReturnValue(start + 61000);
  expect(next()?.visitField).toBe(true);
});

it.each([false, true])(
  "starts the field visit interval only on arrival (reported success: %s)",
  async (reported) => {
    const { store, world, agent, state } = setup();
    const start = Date.now(),
      clock = vi.spyOn(Date, "now").mockReturnValue(start);
    onTestFinished(() => {
      clock.mockRestore();
    });
    const s = state(),
      anchor = { x: 16, y: 69, z: 0 };
    s.landmarks = { home: origin };
    s.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    store.writeRoom(s);
    let x = 0;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position: { ...origin, x },
          food: 13,
          health: 17,
          stock: { wheat: 2 },
        }),
        block: (p: Point) => (p.y === 69 ? "grass_block" : "air"),
        foodCrops: () => [],
        safeApproach: () => true,
      },
      agent,
    );
    const next = () => room.provision(view, () => false);
    const miss = next();
    expect(miss?.visitField).toBe(true);
    if (!miss) throw Error();
    await room.supply(
      miss,
      async () => (reported ? view : null),
      () => true,
    );
    clock.mockReturnValue(start + 1000);
    expect(next()?.visitField).not.toBe(true);
    clock.mockReturnValue(start + 61000);
    const retry = next();
    expect(retry?.visitField).toBe(true);
    if (!retry) throw Error();
    await room.supply(
      retry,
      async () => {
        x = 15;
        return view;
      },
      () => true,
    );
    x = 0;
    clock.mockReturnValue(start + 125000);
    expect(next()?.visitField).not.toBe(true);
    clock.mockReturnValue(start + 242000);
    expect(next()?.visitField).toBe(true);
  },
);

it("keeps falls, water and partial steps distinct from a field surface", () => {
  const { world, blocks } = setup();
  const foot = { x: -2, y: -20, z: 5 };
  const at = { x: -1.3, y: -19.0625, z: 5.5 };
  for (const support of ["air", "water", "stone_slab"]) {
    blocks.set(key(foot), support);
    expect(standingCell(world, at)).toEqual(foot);
  }
  blocks.set(key(foot), "farmland");
  expect(standingCell(world, { ...at, y: -19.5 })).toEqual(foot);
  expect(standingCell(world, at)).toEqual({ ...foot, y: -19 });
});
