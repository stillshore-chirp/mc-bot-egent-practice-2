import { recordWork } from "../../src/control/provision-policy.js";
import { move } from "../../src/control/planning.js";
import {
  address,
  initial as initialExperience,
  observe as readSupplies,
  record,
} from "../../src/control/outcomes.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { residence } from "../../src/control/relay.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

function relayWorkshop() {
  const { store, world, blocks, agent, operator } = setup();
  const entry = { ...origin, x: -1 },
    chest = { ...origin, z: -1 },
    table = { ...origin, z: 1 },
    furnace = { ...chest, x: 1 };
  const state = roomSchema.parse(store.readRoom());
  state.landmarks = { home: chest, bed: entry, respawn: { ...origin, y: 86 } };
  state.experience = initialExperience("overworld", 1);
  state.experience.depart = 1;
  state.experience.descended = true;
  state.relay = {
    dimension: "overworld",
    work: origin,
    entry,
    chest,
    crafting_table: table,
    placed: ["chest", "crafting_table"],
    visits: 1,
    furnace,
  };
  store.writeRoom(state);
  blocks.set(key(chest), "chest");
  blocks.set(key(table), "crafting_table");
  blocks.set(key(furnace), "furnace");
  blocks.set(key(target), "chest");
  blocks.set(key({ ...origin, x: 1, y: 69 }), "cobblestone");
  const stock: Record<string, number> = {
    iron_sword: 1,
    bread: 8,
    torch: 16,
    stone_pickaxe: 2,
    raw_iron: 24,
    coal: 1,
  };
  const w = {
    ...world,
    visibleFloor: () => true,
    blockLight: () => 10,
    baseChests: () => [target],
    context: () => ({ ...world.context(), stock }),
  };
  const v = {
    ...view,
    self: {
      ...view.self,
      inventory: [{ name: "stone_pickaxe", durability: 100, count: 1 }],
    },
  } as unknown as PlayerBodyObservation;
  return { store, state, blocks, agent, stock, w, v, furnace, operator };
}

it.each(["grounded", "falling", "unknown", "move locked"] as const)(
  "distinguishes shore contact from a fall above deep water (%s)",
  async (mode) => {
    const { store, world, blocks, agent, state } = setup();
    // The centre is over water. The edge of the 0.6-wide body overlaps
    // the stone bank at x=12 by just 0.013 blocks.
    let position = { x: 11.713, y: 22, z: 0.5 };
    for (const y of [20, 21]) blocks.set(key({ x: 11, y, z: 0 }), "water");
    for (let x = 12; x <= 18; x++) blocks.set(key({ x, y: 21, z: 0 }), "stone");
    const ore = { x: 18, y: 22, z: 0 };
    blocks.set(key(ore), "iron_ore");
    if (mode === "move locked") {
      const s = state();
      s.locks.push("move_to");
      store.writeRoom(s);
    }
    const pick = { name: "iron_pickaxe", slot: 11, durability: 100 };
    const stock = { iron_pickaxe: 1, iron_sword: 1, bread: 8, torch: 16 };
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          inWater: false,
          position,
          inventory: [pick],
          equipment: { hand: pick },
        },
      }) as unknown as PlayerBodyObservation;
    const room = new ControlRoom(
      store,
      {
        ...world,
        ...(mode === "unknown" ? {} : { onGround: () => mode !== "falling" }),
        context: () => ({ ...world.context(), position, stock }),
        ironSites: () => [ore],
        safeApproach: () => true,
      },
      agent,
    );
    const next = () => room.provision(observe(), () => false);
    const step = next();
    if (mode === "falling" || mode === "unknown") {
      expect(step).toBeUndefined();
      expect(room.upkeep?.reason).toBe("水面で着水を確認");
      return;
    }
    expect(room.upkeep?.reason).not.toBe("水面で着水を確認");
    if (mode === "move locked") {
      expect(step?.op?.kind).not.toBe("move_to");
      return;
    }
    expect(step?.op).toMatchObject({
      kind: "move_to",
      position: { ...ore, x: 18.5, z: 0.5 },
    });
    if (!step) throw Error("missing shore approach");
    await room.supply(
      step,
      async (op) => {
        expect(op.kind).toBe("move_to");
        position = { x: 16.5, y: 22, z: 0.5 };
        return observe();
      },
      () => true,
    );
    expect(next()?.op).toMatchObject({ kind: "dig", position: ore });
  },
);

it.each([
  "stocked",
  "empty",
  "blocked",
  "dry tip",
  "distant",
  "previous trip",
  "unsupported",
])("reassesses the bank after leaving a flooded heading (%s)", (mode) => {
  const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
  const base = { x: 65, y: 70, z: 0 };
  const position = { x: 12, y: 17, z: 0 };
  const face = { x: 13, y: 18, z: 0 };
  const tip = { x: 11, y: 16, z: 0 };
  const axis = {
    origin: { ...tip, x: mode === "distant" ? 1 : 7 },
    dx: 1,
    dz: 0,
  };
  const e = state.experience;
  if (!e || !state.relay) throw Error();
  state.landmarks = { home: base };
  state.prospect = [tip];
  e.alarm = "無収穫の調査が継続";
  e.passage = { ...axis, at: Date.now(), walked: true, walkedTo: 4 };
  if (mode === "previous trip") e.depart = e.passage.at + 1;
  for (const k of [
    "work",
    "entry",
    "chest",
    "crafting_table",
    "furnace",
  ] as const) {
    const p = state.relay[k];
    if (!p) throw Error();
    const q = { ...p, y: 52 };
    state.relay[k] = q;
    if (k !== "work" && k !== "entry") blocks.set(key(q), k);
  }
  state.relay.stay = { depart: 1, probes: e.probes };
  store.writeRoom(state);
  blocks.delete(key(target));
  stock.raw_iron = 4;
  if (mode === "empty") delete stock.stone_pickaxe;
  const world = {
    ...w,
    context: () => ({ ...w.context(), position }),
    block: (p: Point) => {
      if (p.y >= 20) return w.block(p);
      if (mode === "unsupported" && p.x === 12 && p.z === 0 && p.y === 16)
        return "air";
      if (p.x === 11 && p.z === 0 && p.y >= 16)
        return p.y === 16 && mode !== "dry tip" ? "water" : "air";
      if (p.x === 12 && p.z === 0 && p.y >= 17) return "air";
      if (p.x === 13 && p.z === 0 && mode !== "blocked") return "stone";
      return "cobblestone";
    },
  };
  const room = new ControlRoom(store, world, agent);
  // eslint-disable-next-line @typescript-eslint/dot-notation
  const trip = room["provisioner"]["prospect"];
  trip.resumeLevel({ ...world.context(), position: tip }, base);
  trip.rememberBranch(axis, true);
  const held =
    mode === "empty"
      ? view
      : ({
          ...v,
          self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
        } as PlayerBodyObservation);
  const next = room.provision(held, () => false);
  if (mode === "stocked") {
    expect(next).toMatchObject({
      op: { kind: "dig", position: face },
      branch: { origin: position },
    });
  } else if (mode === "dry tip") {
    expect(next).toMatchObject({ survey: tip, returning: false });
  } else {
    expect(next).toMatchObject({
      op: { kind: "move_to", position: { x: 0.5, y: 52, z: 0.5 } },
    });
  }
});

it("restores workshop lighting locally without pulling a miner back from the gallery", () => {
  const { store, agent, stock, w, v, furnace, blocks } = relayWorkshop();
  delete stock.coal;
  delete stock.raw_iron;
  Object.assign(stock, { torch: 0, birch_log: 4, birch_planks: 4 });
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const plan = (position = origin) =>
    new ControlRoom(
      store,
      {
        ...w,
        recipe: survey.recipe.bind(survey),
        ironSites: () => [furnace],
        context: () => ({ ...w.context(), position }),
      },
      agent,
    ).provision(v, () => false);
  expect(plan({ ...origin, y: 58 }) ?? {}).not.toHaveProperty("furnace");
  stock.torch = 8;
  expect(plan() ?? {}).not.toHaveProperty("input");
  stock.torch = 0;
  blocks.set(key(furnace), "air");
  expect(plan() ?? {}).not.toHaveProperty("input");
  blocks.set(key(furnace), "furnace");
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "stick" });
  Object.assign(stock, { stick: 4, birch_planks: 2 });
  expect(plan()).toMatchObject({
    furnace,
    input: { ore: "birch_log", fuel: "birch_planks", count: 2, units: 2 },
  });
  Object.assign(stock, {
    stick: 0,
    charcoal: 2,
    birch_log: 0,
    birch_planks: 2,
  });
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "stick" });
  Object.assign(stock, { stick: 4, birch_planks: 0 });
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "torch" });
});

it.each([
  "clear",
  "equip",
  "dig locked",
  "place locked",
  "reserved",
  "changed",
] as const)(
  "opens a rock kiln bay beside the relay entrance (%s)",
  async (mode) => {
    const { store, world, blocks, agent, state, add } = setup();
    const work = { x: 0, y: 26, z: 0 };
    const bay = { ...work, x: -1, z: -1 };
    if (mode === "reserved")
      await add(
        { kind: "clear", a: bay, b: bay },
        { when: "at", time: Date.now() + 60000 },
      );
    const s = state();
    if (mode === "reserved")
      expect(s.jobs[0]?.intent).toMatchObject({
        kind: "clear",
        a: bay,
        b: bay,
      });
    if (mode === "dig locked") s.locks.push("dig");
    if (mode === "place locked") s.locks.push("place");
    s.landmarks = { home: { ...work, y: 80 } };
    s.relay = {
      dimension: "overworld",
      work,
      entry: { ...work, x: -1 },
      chest: { ...work, z: -1 },
      crafting_table: { ...work, z: 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
    };
    store.writeRoom(s);
    for (const x of [-1, 0, 1])
      for (const z of [-1, 0, 1]) {
        blocks.set(key({ x, y: 25, z }), "stone");
        if (x !== 0 && z !== 0) {
          blocks.set(key({ x, y: 26, z }), "stone");
          if (x !== bay.x || z !== bay.z)
            blocks.set(key({ x, y: 27, z }), "stone");
        }
      }
    blocks.set(key(s.relay.chest), "chest");
    blocks.set(key(s.relay.crafting_table), "crafting_table");
    const stock = {
      spruce_log: 2,
      spruce_planks: 3,
      stick: 3,
      cobblestone: 63,
      stone_pickaxe: 1,
      furnace: 1,
      torch: 0,
      bread: 12,
    };
    const position = { ...work, x: 0.5, z: 0.5 };
    const pick = { name: "stone_pickaxe", count: 1, slot: 9, durability: 100 };
    const held = {
      ...view,
      self: {
        ...view.self,
        position,
        inventory: [pick],
        equipment: { hand: mode === "equip" ? undefined : pick },
      },
    } as unknown as PlayerBodyObservation;
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, stock }),
        recipe: survey.recipe.bind(survey),
        visibleFloor: () => true,
        blockLight: () => 10,
      },
      agent,
    );
    const plan = () => room.provision(held, () => false);
    const step = plan();
    if (mode === "equip") {
      expect(step?.op).toEqual({
        kind: "equip",
        item: pick.name,
        destination: "hand",
      });
      return;
    }
    if (
      mode === "reserved" ||
      mode === "dig locked" ||
      mode === "place locked"
    ) {
      expect(step?.op?.kind).not.toBe("dig");
      return;
    }
    expect(step?.op).toEqual({ kind: "dig", position: bay });
    if (!step) throw Error("missing rock kiln step");
    if (mode === "changed") blocks.set(key(bay), "stone_bricks");
    const dig = vi.fn();
    await room.supply(
      step,
      async (op, _phase, expected, confirm) => {
        dig(op);
        expect(expected).toBe("stone");
        expect(confirm?.()).toBe(true);
        blocks.delete(key(bay));
        return held;
      },
      () => true,
    );
    if (mode === "changed") {
      expect(dig).not.toHaveBeenCalled();
      return;
    }
    expect(dig).toHaveBeenCalledTimes(1);
    expect(plan()?.op).toMatchObject({
      kind: "place",
      item: "furnace",
      position: bay,
    });
  },
);

it.each([
  "outside door",
  "underground",
  "outside workshop",
  "distant furnace",
  "reserved",
  "move_to",
  "open_window",
] as const)("makes local charcoal with a relay (%s)", async (mode) => {
  const { store, world, blocks, agent, state, add } = setup();
  const home = { x: 0, y: 80, z: 0 };
  const furnace = { ...home, z: mode === "distant furnace" ? 9 : 1 };
  const work = { ...home, y: 26 };
  if (mode === "reserved")
    await add(
      { kind: "clear", a: furnace, b: furnace },
      { when: "at", time: Date.now() + 60000 },
    );
  const s = state();
  if (mode === "reserved")
    expect(s.jobs[0]?.intent).toMatchObject({
      kind: "clear",
      a: furnace,
      b: furnace,
    });
  s.landmarks = { home, respawn: home };
  s.relay = {
    dimension: "overworld",
    work,
    entry: { ...work, x: -1 },
    chest: { ...work, z: -1 },
    crafting_table: { ...work, z: 1 },
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  if (mode === "move_to" || mode === "open_window") s.locks.push(mode);
  store.writeRoom(s);
  blocks.set(key(s.relay.chest), "chest");
  blocks.set(key(s.relay.crafting_table), "crafting_table");
  blocks.set(key(home), "chest");
  blocks.set(key(furnace), "furnace");
  for (let x = 0; x <= 9; x++)
    for (const z of [0, 1]) blocks.set(key({ x, y: 79, z }), "stone");
  for (let z = 2; z <= furnace.z; z++)
    blocks.set(key({ x: 0, y: 79, z }), "stone");
  for (const p of [work, s.relay.entry, s.relay.chest, s.relay.crafting_table])
    blocks.set(key({ ...p, y: 25 }), "stone");
  const stock = {
    spruce_log: 2,
    spruce_planks: 4,
    stick: 3,
    wooden_pickaxe: 1,
    wooden_sword: 1,
    wooden_axe: 1,
    cooked_beef: 12,
  };
  let position =
    mode === "underground"
      ? work
      : { ...home, x: mode === "outside workshop" ? 9.5 : 7.5, z: 0.5 };
  const survey = new Survey(
    () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
    "test",
  );
  const w = {
    ...world,
    context: () => ({ ...world.context(), stock, position }),
    ironSites: () => [furnace],
    recipe: survey.recipe.bind(survey),
    blockLight: () => 10,
    safeApproach: () => true,
  };
  expect(residence(state(), w, w.context())?.work).toEqual(work);
  const room = new ControlRoom(store, w, agent);
  const next = () => room.provision(view, () => false);
  const visit = next();
  expect(state().relay?.work).toEqual(work);
  const center = { ...furnace, x: furnace.x + 0.5, z: furnace.z + 0.5 };
  if (mode !== "outside door") {
    expect(visit ?? {}).not.toMatchObject({ furnace });
    if (visit?.op?.kind === "move_to") {
      expect(mode).not.toBe("move_to");
      expect(visit.op.position).not.toEqual(center);
      if (mode === "underground")
        expect(visit.op.position.y).toBeLessThan(home.y);
    }
    return;
  }
  expect(visit).toMatchObject({
    furnace,
    op: { kind: "move_to", position: center },
  });
  if (!visit) throw Error("missing local furnace approach");
  await room.supply(
    visit,
    async (op) => {
      expect(op.kind).toBe("move_to");
      position = { ...center, x: center.x + 1 };
      return view;
    },
    () => true,
  );
  expect(state().smelting).toBeUndefined();
  expect(next()).toMatchObject({
    furnace,
    op: { kind: "open_window", target: { kind: "block", position: furnace } },
    input: { ore: "spruce_log", count: 2, fuel: "spruce_planks", units: 2 },
  });
});

it.each([
  "local",
  "alternate",
  "relay",
  "unloaded",
  "place",
  "gone",
  "move_to",
  "open_window",
  "reserved",
] as const)(
  "resumes charcoal work when a portable furnace cannot be installed (%s)",
  (mode) => {
    const { store, state, blocks, agent, w } = relayWorkshop();
    const site = state.relay;
    if (!site?.furnace) throw Error("missing kiln");
    const kiln = site.furnace;
    const position = { x: 67.5, y: 82, z: 0.5 };
    state.landmarks = { home: { x: 0, y: 80, z: 60 } };
    const failed = { x: 66, y: 82, z: -1 };
    const alternate = { x: 66, y: 82, z: 1 };
    const stock = {
      spruce_log: 2,
      spruce_planks: 4,
      stick: 3,
      iron_pickaxe: 1,
      stone_sword: 1,
      stone_axe: 1,
      stone_hoe: 1,
      stone_shovel: 1,
      cooked_beef: 12,
      torch: 3,
      raw_iron: 21,
      furnace: 1,
      cobblestone: 12,
    };
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    blocks.delete(key(target));
    const bench = { x: 67, y: 82, z: -1 };
    blocks.set(key(bench), "crafting_table");
    const world = {
      ...w,
      block: (p: Point) =>
        mode === "unloaded" && key(p) === key(kiln) ? null : w.block(p),
      craftingTables: () => [bench],
      baseChests: () => [],
      context: () => ({ ...w.context(), position, stock }),
      ironSites: () => [],
      recipe: survey.recipe.bind(survey),
    };
    for (let x = 0; x <= 70; x++)
      for (let z = -2; z <= 2; z++)
        blocks.set(key({ x, y: 81, z }), "stone_bricks");
    blocks.set(key({ ...failed, y: 81 }), "stone");
    if (mode === "alternate") blocks.set(key({ ...alternate, y: 81 }), "stone");
    if (mode === "gone") blocks.delete(key(kiln));
    if (mode === "reserved")
      state.zones.push({
        id: 1,
        kind: "protect",
        dimension: "overworld",
        a: kiln,
        b: kiln,
      });
    if (mode === "move_to" || mode === "open_window" || mode === "place")
      state.locks.push(mode);
    const now = Date.now();
    state.repairs = [
      {
        dimension: "overworld",
        position: { x: -2, y: 72, z: 2 },
        item: "cobblestone",
        evidence: "blast",
        at: now - 30000,
      },
    ];
    if (mode !== "local" && mode !== "place")
      for (const t of [now - 2000, now - 1000])
        recordWork(
          state,
          world,
          world.context(),
          { kind: "place", position: failed, item: "furnace", face: "up" },
          false,
          t,
        );
    store.writeRoom(state);
    expect(residence(state, world, world.context())).toBeDefined();
    const room = new ControlRoom(store, world, agent);
    const action = room.provision(view, () => false);
    if (mode === "alternate" || mode === "local")
      expect(action?.op).toMatchObject({
        kind: "place",
        position: mode === "local" ? failed : alternate,
        item: "furnace",
      });
    else if (mode === "unloaded") {
      expect(action?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, y: 70, z: 0.5 },
      });
      expect(action).not.toHaveProperty("input");
    } else if (mode === "relay" || mode === "place")
      expect(action).toMatchObject({
        op: { kind: "move_to" },
        furnace: kiln,
        input: { ore: "spruce_log", count: 2 },
      });
    else {
      expect(action ?? {}).not.toMatchObject({ furnace: kiln });
      expect(action?.op?.kind).not.toBe("place");
    }
    expect(roomSchema.parse(store.readRoom()).repairs).toEqual(state.repairs);
  },
);
it("rechecks a fresh ore tread as a descent after switching back to a pick", async () => {
  const { store, state, blocks, agent, stock, w, v } = relayWorkshop();
  const e = state.experience;
  if (!e) throw Error();
  const foot = { ...origin, x: 1 };
  const tread = { ...foot, y: 69 };
  const support = { ...foot, y: 68 };
  e.passage = { origin, dx: 1, dz: 0, at: Date.now() };
  e.probes = 1;
  e.sites.push({
    key: "probe/1/70/0",
    result: "新しい岩面",
    at: Date.now(),
    retry: 0,
    cost: 0,
    food: 0,
    wear: 1,
    gained: 0,
    visits: 1,
    dry: 0,
  });
  store.writeRoom(state);
  stock.raw_iron = 4;
  blocks.set(key(tread), "copper_ore");
  blocks.set(key(support), "copper_ore");
  const position = { ...origin, x: 0.5, z: 0.5 };
  const room = new ControlRoom(
    store,
    { ...w, context: () => ({ ...w.context(), position }) },
    agent,
  );
  const held = {
    ...v,
    self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
  } as PlayerBodyObservation;
  const step = room.provision(held, () => false);
  expect(step?.op).toEqual({ kind: "dig", position: tread });
  if (!step) throw Error();
  const execute = vi.fn(async () => held);
  blocks.set(key(support), "air");
  await room.supply(step, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  blocks.set(key(support), "copper_ore");
  await room.supply(
    step,
    async (_op, _phase, _expected, confirm) => {
      expect(confirm?.()).toBe(true);
      position.x = 0.95;
      expect(confirm?.()).toBe(false);
      position.x = 0.5;
      blocks.set(key(support), "lava");
      expect(confirm?.()).toBe(false);
      blocks.set(key(support), "stone");
      blocks.set(key(tread), "air");
      return execute();
    },
    () => true,
  );
  expect(execute).toHaveBeenCalledTimes(1);
});

it("rechecks a remembered unloaded workshop before searching a distant bed for a furnace", async () => {
  const { store, state, stock, w, agent, v, furnace, blocks } = relayWorkshop();
  const relay = state.relay;
  if (!relay) throw Error();
  state.landmarks = {
    home: relay.chest,
    bed: relay.entry,
    respawn: relay.entry,
  };
  store.writeRoom(state);
  delete stock.stone_pickaxe;
  stock.stick = 5;
  stock.cobblestone = 303;
  stock.birch_planks = 1;
  delete stock.coal;
  stock.raw_iron = 42;
  const head = { x: 64, y: 84, z: 5 };
  let position = { x: 85, y: 34, z: 0 };
  let loaded = false;
  const world = {
    ...w,
    context: () => ({ ...w.context(), position }),
    block: (p: Point) => (!loaded && p.x < 4 ? null : w.block(p)),
    beds: () => [
      { head, foot: head, indoor: true, occupied: false, unsafe: false },
    ],
  };
  const room = new ControlRoom(store, world, agent);
  const plan = () => room.provision(v, () => false);
  const next = plan();
  expect(next).toMatchObject({
    op: { kind: "move_to", position: { x: 0.5, y: 70, z: 0.5 } },
  });
  if (!next) throw Error();
  await room.supply(
    next,
    async () => {
      position = origin;
      loaded = true;
      return v;
    },
    () => true,
  );
  expect(plan()).toMatchObject({ furnace, input: { ore: "raw_iron" } });
  blocks.set(key(furnace), "air");
  const after = plan();
  expect(after).not.toMatchObject({ furnace });
});

it.each([
  "surface",
  "missed",
  "no fuel",
  "underground",
  "relay furnace",
  "move_to",
  "open_window",
])("visits a surface furnace for a feasible iron batch (%s)", async (mode) => {
  const { store, world, blocks, agent, state } = setup();
  const home = { x: 0, y: 80, z: 0 };
  const surface = { ...home, z: 1 };
  const work = { x: 0, y: 26, z: 0 };
  const local = { ...work, x: 1, z: -1 };
  const relay = {
    dimension: "overworld",
    work,
    entry: { ...work, x: -1 },
    chest: { ...work, z: -1 },
    crafting_table: { ...work, z: 1 },
    placed: ["chest", "crafting_table"],
    visits: 1,
    ...(mode === "relay furnace" ? { furnace: local } : {}),
  };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home, respawn: home },
      relay,
      locks: mode === "move_to" || mode === "open_window" ? [mode] : [],
    }),
  );
  blocks.set(key(relay.chest), "chest");
  blocks.set(key(relay.crafting_table), "crafting_table");
  blocks.set(key(home), "chest");
  blocks.set(key(surface), "furnace");
  for (let x = 0; x <= 7; x++)
    for (const z of [0, 1]) blocks.set(key({ x, y: 79, z }), "stone");
  for (const p of [work, relay.entry, relay.chest, relay.crafting_table])
    blocks.set(key({ ...p, y: 25 }), "stone");
  if (relay.furnace) blocks.set(key(local), "furnace");
  const stock = {
    raw_iron: 28,
    iron_ingot: 1,
    spruce_planks: mode === "no fuel" ? 0 : 2,
    cobblestone: 381,
    stone_pickaxe: 2,
    iron_sword: 1,
    iron_axe: 1,
    iron_shovel: 1,
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
    iron_boots: 1,
    bread: 12,
    torch: 148,
  };
  const atRelay = mode === "underground" || mode === "relay furnace";
  let position = atRelay ? work : { ...home, x: 7.5, z: 0.5 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), position, stock }),
      blockLight: () => 10,
      ironSites: () => (relay.furnace ? [surface, local] : [surface]),
    },
    agent,
  );
  const plan = () => room.provision(view, () => false);
  const input = { ore: "raw_iron", count: 3, fuel: "spruce_planks", units: 2 };
  const first = plan();
  if (mode === "relay furnace") {
    expect(first).toMatchObject({
      furnace: local,
      input,
      op: { kind: "open_window" },
    });
    return;
  }
  if (mode !== "surface" && mode !== "missed") {
    expect(first ?? {}).not.toMatchObject({ furnace: surface });
    if (first?.op?.kind === "move_to") {
      expect(mode).not.toBe("move_to");
      expect(first.op.position).not.toEqual({ x: 0.5, y: 80, z: 1.5 });
      if (atRelay) expect(first.op.position.y).toBeLessThan(home.y);
    }
    return;
  }
  expect(first).toMatchObject({
    furnace: surface,
    op: { kind: "move_to", position: { x: 0.5, y: 80, z: 1.5 } },
  });
  if (!first) throw Error("missing furnace approach");
  const executed: string[] = [];
  await room.supply(
    first,
    async (op) => {
      executed.push(op.kind);
      if (mode === "missed") return null;
      position = { x: 1.5, y: 80, z: 1.5 };
      return view;
    },
    () => true,
  );
  expect(executed).toEqual(["move_to"]);
  const saved = state();
  expect(saved.smelting).toBeUndefined();
  expect(saved.firing).toBeUndefined();
  expect(saved.deferredBatch).toBeUndefined();
  const next = plan();
  if (mode === "missed") {
    expect(next?.op ?? {}).not.toMatchObject({
      kind: "open_window",
      target: { position: surface },
    });
    return;
  }
  expect(next).toMatchObject({
    furnace: surface,
    input,
    op: { kind: "open_window", target: { kind: "block", position: surface } },
  });
});

it("smelts at the relay and resumes through the passage without inspecting the surface", () => {
  const { store, agent, stock, w, v, furnace } = relayWorkshop();
  const next = () => new ControlRoom(store, w, agent).provision(v, () => false);
  stock.raw_iron = 23;
  expect(next()?.op?.kind).toBe("move_to");
  stock.raw_iron = 24;
  expect(next()).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 8, units: 1, fuel: "coal" },
  });
  delete stock.coal;
  stock.birch_log = 1;
  expect(next()?.op).toMatchObject({ kind: "craft", item: "birch_planks" });
  delete stock.raw_iron;
  expect(next()).toMatchObject({
    op: { kind: "move_to" },
    phase: "水平坑道の新しい面へ前進",
  });
});

it.each([
  [0, "intact"],
  [4, "intact"],
  [4, "removed"],
  [4, "water"],
  [4, "lava"],
  [4, "magma_block"],
] as const)(
  "returns to the workshop after an exhausted heading with %i raw iron (%s)",
  (n, condition) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    stock.raw_iron = n;
    const position = { ...origin, x: 12 };
    state.prospect = [position];
    state.landmarks = { home: { ...origin, y: 86, x: 65 } };
    const e = state.experience;
    if (!e || !state.relay || !state.landmarks.home) throw Error();
    e.alarm = "無収穫の調査が継続";
    state.relay.stay = { depart: 1, probes: e.probes };
    store.writeRoom(state);
    const intact = condition === "intact";
    if (condition === "removed") blocks.delete(key(state.relay.chest));
    else if (!intact) {
      const floor = condition === "magma_block";
      for (const p of [state.relay.work, state.relay.entry])
        blocks.set(key({ ...p, y: p.y - Number(floor) }), condition);
    }
    blocks.delete(key(target));
    const room = new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position }) },
      agent,
    );
    // Seed the observed return leg without replacing any planning methods.
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    trip.resumeWorkshop(w.context(), state.landmarks.home, state.relay.entry);
    trip.recordResult(
      { survey: position, phase: "return", returning: true, via: true },
      true,
    );
    const plan = room.provision(v, () => false);
    if (!intact) {
      expect(plan).toMatchObject({
        survey: state.landmarks.home,
        returning: true,
      });
      return;
    }
    expect(plan).toMatchObject({
      survey: origin,
      returning: false,
      relayEntry: state.relay.entry,
    });
  },
);

it.each([
  "ready",
  "empty",
  "hurt",
  "hungry",
  "reserved",
  "locked",
  "surface",
  "ordinary",
  "snacks",
  "two",
  "one",
  "no route",
  "local",
] as const)(
  "relay meals keep a fit miner working instead of climbing for one steak (%s)",
  async (mode) => {
    const { store, world, blocks, agent, state, add } = setup();
    if (mode === "reserved")
      await add(
        { kind: "supply", item: "cooked_beef", count: 3 },
        { when: "at", time: Date.now() + 60000 },
      );
    const s = state();
    const home = { x: 0, y: 80, z: 0 };
    const work = { ...home, y: 26 };
    const chest = { ...work, z: -1 };
    const entry = { ...work, x: -1 };
    const table = { ...work, z: 1 };
    const tip = { x: 7, y: 16, z: 1 };
    s.landmarks = { home, respawn: home };
    s.experience = initialExperience("overworld", 1);
    s.experience.depart = 1;
    s.experience.descended = true;
    s.experience.galleries =
      mode === "no route"
        ? []
        : [{ y: tip.y, line: tip.z, alongX: true, low: tip.x, high: 12 }];
    s.relay = {
      dimension: "overworld",
      work,
      entry,
      chest,
      crafting_table: table,
      placed: ["chest", "crafting_table"],
      visits: 1,
      stay: { depart: 1, probes: 0 },
      cache: { at: Date.now(), stock: {} },
    };
    const surface = mode === "surface" || mode === "ordinary";
    const position = surface ? { ...home, x: 1 } : work;
    if (mode === "ordinary") delete s.relay;
    s.storageMemory = [
      {
        position: mode === "local" ? { ...work, x: 2 } : home,
        dimension: "overworld",
        at: Date.now(),
        stock: { cooked_beef: 32 },
        space: { cooked_beef: 32 },
      },
    ];
    if (mode === "locked") s.locks.push("move_to");
    store.writeRoom(s);
    for (const p of [work, entry, chest, table, tip])
      blocks.set(key({ ...p, y: p.y - 1 }), "stone");
    blocks.set(key(chest), "chest");
    blocks.set(key(table), "crafting_table");
    blocks.set(key(home), "chest");
    blocks.set(key({ ...tip, x: 6, y: 17 }), "stone");
    const box = mode === "local" ? { ...work, x: 2 } : home;
    blocks.set(key(box), "chest");
    const stock = {
      stone_pickaxe: 2,
      torch: 8,
      cooked_beef:
        mode === "empty" || mode === "snacks"
          ? 0
          : mode === "two"
            ? 2
            : mode === "one"
              ? 1
              : 3,
      sweet_berries: mode === "snacks" ? 3 : 0,
    };
    const pick = { name: "stone_pickaxe", count: 1, durability: 90, slot: 9 };
    const held = {
      ...view,
      self: {
        ...view.self,
        position,
        equipment: { hand: pick },
        inventory: [
          pick,
          { ...pick, slot: 10 },
          { name: "torch", count: 8, slot: 11 },
          { name: "cooked_beef", count: stock.cooked_beef, slot: 12 },
        ].filter((item) => item.count),
      },
    } as unknown as PlayerBodyObservation;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          stock,
          health: mode === "hurt" ? 4 : 20,
          food: mode === "hungry" ? 6 : 20,
        }),
        visibleFloor: () => true,
        blockLight: () => 10,
        baseChests: () => [box],
      },
      agent,
    );
    const step = room.provision(held, () => false);
    if (surface || mode === "local")
      expect(step).toMatchObject({
        storage: { position: box },
        take: { item: "cooked_beef", count: mode === "surface" ? 9 : 1 },
        op: { kind: "open_window" },
      });
    else if (mode === "ready" || mode === "two")
      expect(step).toMatchObject({
        survey: tip,
        returning: false,
        op: { kind: "move_to" },
      });
    else if (mode === "locked") expect(step?.op?.kind).not.toBe("move_to");
    else
      expect(step).toMatchObject({
        storage: { position: home },
        take: { item: "cooked_beef" },
        op: { kind: "move_to" },
      });
  },
);

it.each([
  "ready",
  "low torches",
  "hungry",
  "move_to",
  "dig",
  "via failed",
  "via short",
  "via missed",
  "via gap",
  "via locked",
  "via direct",
  "first shortage",
  "empty relay",
  "torch supply",
  "coal supply",
  "hungry after visit",
  "cut off",
  "old landing",
  "other departure",
  "unknown cache",
  "missed landing",
  "partial light",
  "second landing",
  "after cut",
  "interrupted transfer",
  "interrupted probe",
  "failed target",
  "failed restock",
  "old departure",
] as const)(
  "gallery transfer bypasses the relay only when prepared to mine (%s)",
  async (mode) => {
    const { store, world, blocks, state, agent } = setup();
    const home = { x: 0, y: 80, z: 0 };
    const work = { ...home, y: 26 };
    const start = { x: 11, y: 16, z: 0 };
    const end = { x: 6, y: 16, z: 6 };
    const now = Date.now();
    const depleted = [
      "first shortage",
      "empty relay",
      "torch supply",
      "coal supply",
      "hungry after visit",
      "cut off",
      "old landing",
      "other departure",
      "failed target",
      "failed restock",
      "unknown cache",
      "missed landing",
      "partial light",
      "second landing",
      "after cut",
      "interrupted transfer",
      "interrupted probe",
      "old departure",
    ].includes(mode);
    const revisiting = depleted && mode !== "first shortage";
    const depart = now - (depleted ? 1200000 : 60000);
    const s = state();
    s.landmarks = { home };
    s.prospect = [start];
    s.experience = initialExperience("overworld", depart);
    s.experience.depart = depart;
    s.experience.descended = true;
    s.experience.alarm = "無収穫の調査が継続";
    s.experience.galleries = [start, end].map((p) => ({
      y: p.y,
      line: p.z,
      alongX: true,
      low: -2,
      high: p.x,
    }));
    s.relay = {
      dimension: "overworld",
      work,
      entry: { ...work, x: -1 },
      chest: { ...work, z: -1 },
      crafting_table: { ...work, z: 1 },
      furnace: { ...work, x: 1, z: -1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
      stay: { depart: depart - 60000, probes: 0 },
      cache: { at: now, stock: {} },
    };
    if (mode === "move_to" || mode === "dig") s.locks.push(mode);
    for (const name of ["chest", "crafting_table", "furnace"] as const) {
      const p = s.relay[name];
      if (p) blocks.set(key(p), name);
    }
    blocks.set(key(s.relay.entry), "torch");
    const stock = {
      stone_pickaxe: depleted ? 1 : 2,
      torch:
        mode === "partial light"
          ? 4
          : depleted
            ? 0
            : mode === "low torches"
              ? 4
              : 8,
      cooked_beef: depleted ? 12 : 11,
      raw_iron: depleted ? 18 : 0,
      stick: depleted ? 3 : 0,
    };
    if (depleted) {
      const e = s.experience;
      e.probes = 509;
      const cache = {
        at: revisiting ? now - 960000 : depart - 1000,
        stock: {
          cobblestone: 64,
          ...(mode === "torch supply" ? { torch: 16 } : {}),
          ...(mode === "coal supply" ? { coal: 8 } : {}),
        },
      };
      s.relay.cache = cache;
      s.storageMemory = [
        {
          ...cache,
          dimension: "overworld",
          position: s.relay.chest,
          space: {},
        },
      ];
      if (revisiting) {
        s.relay.lastVisit = depart;
        s.relay.detour = depart;
        s.relay.stay = { depart, probes: e.probes };
        s.prospect = [mode === "other departure" ? end : work, start];
        // A recent walk back through the workshop does not refresh the chest.
        if (mode === "unknown cache") {
          delete s.relay.cache;
          s.storageMemory = [];
        }
        const via = ["second landing", "after cut", "old departure"].includes(
          mode,
        );
        const intermediate = { ...start, x: start.x + 4 };
        if (via) s.prospect = [work, intermediate, start];
        const age = mode === "old landing" ? 121000 : 1000;
        const first = mode === "old departure" ? 121000 : age + 10000;
        const reading = readSupplies({ stock, health: 20, food: 20 });
        for (const [id, p, ago] of [
          ["relay", work, first + 11000],
          ...(via ? [["intermediate", intermediate, first] as const] : []),
          ["landing", start, age],
        ] as const)
          record(
            e,
            id,
            address("gallery", p),
            "move_to",
            reading,
            reading,
            id === "relay" || mode !== "missed landing",
            now - ago - 8000,
            now - ago,
          );
        if (
          [
            "interrupted transfer",
            "interrupted probe",
            "failed target",
            "failed restock",
          ].includes(mode)
        ) {
          const interrupted =
            mode === "failed target" ? end : { ...start, x: 8 };
          const probe = mode === "interrupted probe";
          record(
            e,
            "interrupted",
            address(
              probe
                ? "probe"
                : mode === "failed restock"
                  ? "storage"
                  : "gallery",
              interrupted,
            ),
            probe ? "dig" : "move_to",
            reading,
            undefined,
            false,
            now - 800,
            now - 100,
          );
        }
        if (mode === "after cut")
          record(
            e,
            "cut",
            address("probe", { ...start, y: 17 }),
            "dig",
            reading,
            reading,
            true,
            now - 800,
            now - 100,
          );
      }
    }
    if (mode.startsWith("via")) {
      s.experience.galleries = [];
      blocks.set(key({ ...work, y: work.y - 1 }), "stone");
      const direct = move(work, "", 0.45).op;
      if (!direct) throw Error();
      if (mode !== "via direct")
        for (const t of [now - 2000, now - 1000])
          recordWork(s, world, world.context(), direct, false, t);
      if (mode === "via locked") s.locks.push("move_to");
    }
    store.writeRoom(s);
    const pick = { name: "stone_pickaxe", count: 1, durability: 90, slot: 9 };
    const held = {
      ...view,
      self: {
        ...view.self,
        position: start,
        equipment: { hand: pick },
        inventory: [
          pick,
          ...(depleted ? [] : [{ ...pick, slot: 10 }]),
          { name: "torch", count: stock.torch, slot: 11 },
          { name: "cooked_beef", count: stock.cooked_beef, slot: 12 },
          { name: "raw_iron", count: stock.raw_iron, slot: 13 },
          { name: "stick", count: stock.stick, slot: 14 },
        ].filter((item) => item.count > 0),
      },
    } as unknown as PlayerBodyObservation;
    let position = start;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          stock,
          food: mode === "hungry" || mode === "hungry after visit" ? 13 : 20,
        }),
        block: (p) => {
          const { x, y, z } = p;
          if (y >= 25) return y === 25 ? "stone" : world.block(p);
          if (y === 15) return "stone";
          if (y >= 16 && y <= 18) {
            if (mode === "via short" && x < 5) return "cobblestone";
            if (mode === "via gap" && x === 7) return "water";
            if (mode === "via short" && !z && x === 7) return "cave_air";
            if (mode === "cut off" && z === 3 && x === end.x) return "water";
            if (z === end.z && x === end.x + 1) return "stone";
            // Five steps west to the bend, then six south to the hidden face.
            if (
              (z === 0 && x >= -2 && x <= start.x) ||
              (x === end.x && z >= 0 && z <= end.z) ||
              (z === end.z && x >= -2 && x <= end.x)
            )
              return "air";
          }
          return "cobblestone";
        },
        visibleFloor: () => false,
        blockLight: () => 10,
      },
      agent,
    );
    const next = room.provision(held, () => false);
    if (mode.startsWith("via")) {
      if (mode === "via locked" || mode === "via gap")
        expect(next?.op?.kind).not.toBe("move_to");
      else if (mode === "via direct") expect(next?.survey).toEqual(work);
      else
        expect(next).toMatchObject({
          via: true,
          survey: { x: mode === "via short" ? 5 : 0, y: 16, z: 0 },
          op: { kind: "move_to", range: 0.45 },
        });
      if (mode === "via short" || mode === "via missed") {
        if (!next?.survey) throw Error();
        const goal = next.survey;
        await room.supply(
          next,
          async () => {
            // A transport acknowledgement alone must not unlock a retry.
            if (mode === "via short") position = goal;
            return held;
          },
          () => true,
        );
        const saved = roomSchema.parse(store.readRoom());
        expect(saved.relay?.visits).toBe(1);
        expect(
          saved.workMisses?.find((m) => m.target === s.workMisses?.[0]?.target)
            ?.count,
        ).toBe(mode === "via short" ? 1 : 2);
        if (mode === "via short") {
          const there = {
            ...held,
            self: {
              ...held.self,
              position: { ...held.self.position, ...position },
            },
          };
          const again = room.provision(there, () => false);
          expect(again?.survey).toEqual(work);
          if (!again) throw Error();
          await room.supply(
            again,
            async () => null,
            () => true,
          );
          expect(
            roomSchema
              .parse(store.readRoom())
              .workMisses?.find((m) => m.target === s.workMisses?.[0]?.target)
              ?.count,
          ).toBe(2);
        }
      }
      return;
    }
    const direct = {
      kind: "move_to",
      position: { x: end.x + 0.5, y: end.y, z: end.z + 0.5 },
    };
    if (
      [
        "ready",
        "empty relay",
        "partial light",
        "second landing",
        "after cut",
        "interrupted transfer",
        "interrupted probe",
      ].includes(mode)
    )
      expect(next).toMatchObject({ op: direct, survey: end, returning: false });
    else if (
      mode === "first shortage" ||
      mode === "torch supply" ||
      mode === "coal supply"
    )
      expect(next).toMatchObject({ op: { kind: "move_to" }, survey: work });
    else if (mode === "move_to") expect(next?.op?.kind).not.toBe("move_to");
    else expect(next?.op ?? {}).not.toMatchObject(direct);
  },
);

it.each([
  [8, 8, 20],
  [3, 8, 20],
  [2, 8, 20],
  [1, 8, 20],
  [1, 29, 20],
  [1, 4, 20],
  [0, 8, 13],
  [0, 16, 15],
  [0, 16, 14],
  [2, 4, 20],
  [0, 4, 12],
  [0, 4, 20],
  [4, 4, 20],
  [4, 8, 20],
])(
  "rechecks the iron face with %i bread and %i torches at %i food",
  async (bread, torches, food) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    const e = state.experience;
    if (!e) throw Error();
    stock.raw_iron = 4;
    // Keep the workshop below the surface, with the lower tunnel in range.
    state.landmarks = { home: { ...origin, y: 78, x: 40 } };
    const end = { x: 7, y: 24, z: 1 };
    e.galleries = [
      { y: 55, line: 1, alongX: true, low: 1, high: 4 },
      { y: 24, line: 1, alongX: true, low: 7, high: 12 },
    ];
    store.writeRoom(state);
    let position = origin;
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({
          ...w.context(),
          position,
          food: position === origin ? 20 : food,
        }),
      },
      agent,
    );
    const held = {
      ...v,
      self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
    } as PlayerBodyObservation;
    const plan = () => room.provision(held, () => false);
    const step = plan();
    expect(step).toMatchObject({ survey: end, returning: false });
    if (!step) throw Error();
    const wall = { ...end, x: 6, y: 25 };
    if (bread === 1 || bread === 2 || bread === 4) {
      // A spent torch marker has no wall left. Approach a fresh face instead.
      wall.x = 4;
      blocks.set(key({ ...end, x: 6, y: 23 }), "stone");
      blocks.set(key({ ...end, x: 5, y: 23 }), "stone");
    }
    blocks.set(key(wall), "stone");
    blocks.set(key({ ...end, y: 23 }), "stone");
    await room.supply(
      step,
      async () => {
        position = bread === 4 ? { ...end, x: 6 } : end;
        stock.bread = bread;
        stock.torch = torches;
        return held;
      },
      () => true,
    );
    if (bread === 1 || bread === 2 || bread === 4) {
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
      onTestFinished(() => {
        clock.mockRestore();
      });
      const shift = plan();
      const side = { ...end, x: 5 };
      expect(shift).toMatchObject({ survey: side, returning: false });
      if (!shift) throw Error();
      await room.supply(
        shift,
        async () => {
          position = side;
          return held;
        },
        () => true,
      );
    }
    if (food < 14) expect(plan()?.op?.kind).not.toBe("dig");
    else expect(plan()?.op).toEqual({ kind: "dig", position: wall });
  },
);

it.each([
  [34, 6, true],
  [35, 0, true],
  [36, 6, true],
  [36, 0, false],
  [36, 64, false],
] as const)(
  "checks iron pickup space with %i occupied slots and %i raw iron",
  async (used, count, fits) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    if (!state.experience) throw Error();
    stock.raw_iron = 6;
    state.landmarks = { home: { ...origin, y: 78, x: 40 } };
    const end = { x: 7, y: 24, z: 1 };
    state.experience.galleries = [
      { y: 55, line: 1, alongX: true, low: 1, high: 4 },
      { y: 24, line: 1, alongX: true, low: 7, high: 12 },
    ];
    store.writeRoom(state);
    let position = origin;
    const wall = { ...end, x: 6, y: 25 };
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), position }),
        ironSites: () => [wall],
      },
      agent,
    );
    const held = {
      ...v,
      self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
    } as PlayerBodyObservation;
    const step = room.provision(held, () => false);
    if (!step) throw Error();
    blocks.set(key(wall), "stone");
    blocks.set(key({ ...end, y: 23 }), "stone");
    await room.supply(
      step,
      async () => {
        position = end;
        return held;
      },
      () => true,
    );
    stock.raw_iron = count;
    const packed = {
      ...held,
      self: {
        ...held.self,
        inventory: Array.from({ length: used }, (_, i) => ({
          ...(i === 0
            ? v.self.inventory[0]
            : i === 1 && count
              ? { name: "raw_iron", count, stackSize: 64 }
              : { name: "saddle", count: 1 }),
          slot: i + 9,
        })),
      },
    } as PlayerBodyObservation;
    const plan = () => room.provision(packed, () => false)?.op;
    expect.soft(plan()?.kind === "dig").toBe(fits);
    blocks.set(key(wall), "iron_ore");
    expect.soft(plan()?.kind === "dig").toBe(fits);
    const visible = {
      ...packed,
      perception: {
        ...packed.perception,
        blocks: [
          {
            name: "iron_ore",
            stateId: 1,
            distance: 1.5,
            properties: {},
            position: { ...wall, dimension: "overworld" },
          },
        ],
      },
    } as PlayerBodyObservation;
    expect(room.provision(visible, () => false)?.op?.kind === "dig").toBe(fits);
  },
);

it("clears a slot before leaving the workshop if a short cut will fill the next stack", () => {
  const { store, stock, w, agent, v } = relayWorkshop();
  delete stock.coal;
  Object.assign(stock, { raw_iron: 38, andesite: 64, cobblestone: 505 });
  const plan = (n: number, position = origin) =>
    new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position }) },
      agent,
    ).provision(
      {
        ...v,
        self: {
          ...v.self,
          inventory: Array.from({ length: n }, (_, i) => ({
            ...v.self.inventory[0],
            slot: i + 9,
            ...(i < 8
              ? {
                  name: "cobblestone",
                  count: i === 7 ? (stock.cobblestone ?? 0) - 448 : 64,
                }
              : {}),
          })),
        },
      } as PlayerBodyObservation,
      () => false,
    );
  expect(plan(32)?.deposit).toBeUndefined();
  expect(plan(33, { ...origin, y: 58 })?.deposit).toBeUndefined();
  stock.cobblestone = 504;
  expect(plan(33)?.deposit).toBeUndefined();
  stock.cobblestone = 505;
  expect(plan(33)).toMatchObject({
    deposit: { item: "andesite", count: 64 },
    sortingAt: "overworld/" + key(origin),
  });
});

it.each([
  "continue",
  "five fit",
  "four fit",
  "full chest",
  "reserved",
  "not started",
  "expired",
])("checks relay sorting after stowing gravel (%s)", async (mode) => {
  const { store, state, stock, w, agent, v, blocks, operator } =
    relayWorkshop();
  if (!state.relay) throw Error("missing relay");
  const { chest } = state.relay;
  blocks.delete(key(target));
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  delete stock.coal;
  Object.assign(stock, {
    cobblestone: 69,
    gravel: mode === "not started" ? 0 : 1,
    saddle: 25,
  });
  if (mode === "not started") {
    state.storageMemory = [
      {
        position: chest,
        dimension: "overworld",
        at: now,
        stock: { gravel: 1, cobblestone: 1, stone: 1600 },
        space: { cobblestone: 63, gravel: 63 },
      },
    ];
    store.writeRoom(state);
  }
  const room = new ControlRoom(store, { ...w, baseChests: () => [] }, agent);
  if (mode === "reserved")
    await room.command(
      {
        request: crypto.randomUUID(),
        dimension: "overworld",
        command: {
          op: "add",
          urgent: false,
          plan: {
            title: "reserve stone",
            priority: 50,
            intent: { kind: "supply", item: "cobblestone", count: 33 },
            schedule: { when: "at", time: now + 120000 },
            goal: "",
            deadline: null,
          },
        },
      },
      operator,
    );
  const observe = () => {
    const inventory = Object.entries(stock)
      .flatMap(([name, count]) => {
        const size = ["saddle", "stone_pickaxe", "iron_sword"].includes(name)
          ? 1
          : 64;
        return Array.from({ length: Math.ceil(count / size) }, (_, i) => ({
          name,
          count: Math.min(size, count - i * size),
          durability: 100,
        }));
      })
      .map((item, i) => ({ ...item, slot: i + 9 }));
    return {
      ...v,
      self: { ...v.self, inventory },
    } as unknown as PlayerBodyObservation;
  };
  // The gravel takes the last empty slot. Only the partial stack remains.
  const capacity: Record<string, number> = {
    "full chest": 0,
    "four fit": 4,
    "five fit": 5,
  };
  let stone = 64 - (capacity[mode] ?? 63);
  let gravel = 0;
  const plan = () => room.provision(observe(), () => false);
  const transfer = async (item: string, count: number) => {
    const action = plan();
    expect(action).toMatchObject({
      storage: { position: chest },
      deposit: { item, count },
      op: { kind: "open_window", target: { kind: "block", position: chest } },
    });
    if (!action) throw Error("missing relay deposit");
    const ops: string[] = [];
    await room.supply(
      action,
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "window_close") return observe();
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "inventory_to_window",
            item,
            count,
          });
          stock[item] = (stock[item] ?? 0) - count;
          if (item === "gravel") gravel += count;
          else stone += count;
        }
        const slots = Array.from({ length: 63 }, (_, i) => {
          if (i === 0) return gravel ? { name: "gravel", count: gravel } : null;
          if (i === 1) return { name: "cobblestone", count: stone };
          return i < 27 ? { name: "stone", count: 64 } : null;
        });
        return {
          ...observe(),
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
            slots,
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    expect(ops).toEqual(["open_window", "window_transfer", "window_close"]);
  };
  if (mode !== "not started") {
    expect(observe().self.inventory).toHaveLength(34);
    await transfer("gravel", 1);
  }
  expect(observe().self.inventory).toHaveLength(33);
  if (mode === "expired") clock.mockReturnValue(now + 60000);
  if (mode === "continue" || mode === "five fit") {
    await transfer("cobblestone", mode === "five fit" ? 5 : 37);
    expect(observe().self.inventory).toHaveLength(32);
    expect(stock.raw_iron).toBe(24);
  } else {
    expect(plan()?.deposit).toBeUndefined();
    expect(stock.cobblestone).toBe(69);
  }
});

it.each([
  "full",
  "spare slots",
  "andesite",
  "logs",
  "boards",
  "craft locked",
  "one log",
  "other chest",
  "room below",
  "unknown",
  "stale",
  "place locked",
  "no materials",
  "occupied",
  "lid blocked",
  "no support",
])("relay expansion above a confirmed full chest (%s)", (mode) => {
  const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
  if (!state.relay) throw Error("missing relay");
  const { chest, work, entry, crafting_table: table } = state.relay;
  const upper = { ...chest, y: chest.y + 1 };
  for (const p of [work, entry, chest, table])
    blocks.set(key({ ...p, y: p.y - 1 }), "stone");
  if (mode !== "no support")
    blocks.set(key({ ...upper, z: upper.z - 1 }), "stone");
  if (mode === "occupied") blocks.set(key(upper), "stone");
  if (mode === "lid blocked")
    blocks.set(key({ ...upper, y: upper.y + 1 }), "stone");
  if (mode !== "other chest") blocks.delete(key(target));
  if (mode === "place locked") state.locks.push("place");
  if (mode === "craft locked") state.locks.push("craft");
  const now = Date.now();
  const cache = {
    at: mode === "stale" ? now - 180000 : now,
    // Seventeen stacks of cobblestone and ten of stone fill all 27 slots.
    stock: { cobblestone: 1088, stone: mode === "room below" ? 576 : 640 },
  };
  state.storageMemory = [];
  if (mode !== "unknown") {
    state.relay.cache = cache;
    state.storageMemory.push({
      ...cache,
      dimension: "overworld",
      position: chest,
      space: { cobblestone: mode === "room below" ? 64 : 0, andesite: 0 },
    });
  }
  if (mode === "other chest")
    state.storageMemory.push({
      dimension: "overworld",
      position: target,
      at: now,
      stock: {},
      space: { cobblestone: 64 },
    });
  store.writeRoom(state);
  Object.assign(stock, {
    raw_iron: 4,
    [mode === "andesite" ? "andesite" : "cobblestone"]: 662,
  });
  if (mode === "logs" || mode === "one log")
    Object.assign(stock, {
      spruce_log: mode === "logs" ? 5 : 1,
      spruce_planks: 2,
    });
  else if (mode === "boards" || mode === "craft locked")
    stock.spruce_planks = 10;
  else if (mode !== "no materials")
    Object.assign(stock, { chest: 1, spruce_log: 5 });
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const inventory = Object.entries(stock).flatMap(([name, count]) => {
    const size = name === "stone_pickaxe" || name === "iron_sword" ? 1 : 64;
    return Array.from({ length: Math.ceil(count / size) }, (_, i) => ({
      name,
      count: Math.min(size, count - i * size),
      durability: 100,
    }));
  });
  stock.saddle = (mode === "spare slots" ? 30 : 34) - inventory.length;
  for (let i = 0; i < stock.saddle; i++)
    inventory.push({ name: "saddle", count: 1, durability: 100 });
  const room = new ControlRoom(
    store,
    {
      ...w,
      recipe: survey.recipe.bind(survey),
      baseChests: () => (mode === "other chest" ? [target] : []),
    },
    agent,
  );
  const step = room.provision(
    {
      ...v,
      self: {
        ...v.self,
        inventory: inventory.map((item, i) => ({ ...item, slot: i + 9 })),
      },
    } as unknown as PlayerBodyObservation,
    () => false,
  );
  const place = { kind: "place", item: "chest" };
  if (mode === "full" || mode === "andesite")
    expect(step?.op).toMatchObject({
      ...place,
      position: upper,
      face: "south",
    });
  else expect(step?.op ?? {}).not.toMatchObject(place);
  if (mode === "logs" || mode === "boards")
    expect(step?.op).toMatchObject({
      kind: "craft",
      item: mode === "logs" ? "spruce_planks" : "chest",
    });
  if (mode === "craft locked" || mode === "one log" || mode === "no materials")
    expect(step?.op ?? {}).not.toMatchObject({ kind: "craft", item: "chest" });
  if (mode === "other chest")
    expect(step).toMatchObject({
      storage: { position: target },
      deposit: { item: "cobblestone", count: 64 },
    });
});

it("chooses workshop overflow when the relay cannot take a complete stack", () => {
  const { store, state, stock, w, agent, v } = relayWorkshop();
  if (!state.relay) throw Error();
  Object.assign(stock, { raw_iron: 4, gravel: 1, cobblestone: 119 });
  state.storageMemory = [state.relay.chest, target].map((position, i) => ({
    dimension: "overworld",
    position,
    at: Date.now(),
    stock: {},
    space: { gravel: i ? 64 : 0, cobblestone: i ? 64 : 14 },
  }));
  store.writeRoom(state);
  const room = new ControlRoom(store, w, agent);
  const plan = (n: number) =>
    room.provision(
      {
        ...v,
        self: {
          ...v.self,
          inventory: Array.from({ length: n }, (_, i) => ({
            ...v.self.inventory[0],
            slot: i + 9,
          })),
        },
      } as PlayerBodyObservation,
      () => false,
    );
  expect(plan(33)?.deposit).toBeUndefined();
  expect(plan(34)).toMatchObject({
    storage: { position: target },
    deposit: { item: "cobblestone", count: 64 },
    sortingAt: "overworld/" + key(origin),
  });
});

it.each(["new", "returned"])(
  "resumes a flooded iron landing from a displaced camp (%s)",
  async (mode) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    const e = state.experience;
    if (!e || !state.relay) throw Error();
    const start = { x: -10, y: 51, z: 0 };
    const chest = { ...start, x: -5 };
    const tip = { x: 11, y: 16, z: 0 };
    const bank = { ...tip, x: 12, y: 17 };
    const face = { ...bank, x: 13, y: 18 };
    for (const k of [
      "work",
      "entry",
      "chest",
      "crafting_table",
      "furnace",
    ] as const) {
      const p = state.relay[k];
      if (!p) throw Error();
      state.relay[k] = { ...p, y: 52 };
    }
    state.landmarks = { home: chest, bed: start, respawn: start };
    state.relay.stay = { depart: 1, probes: e.probes };
    delete e.depart;
    delete e.descended;
    e.galleries = [{ y: 16, line: 0, alongX: true, low: 11, high: 21 }];
    blocks.delete(key(target));
    blocks.set(key(chest), "chest");
    blocks.set(key(state.relay.crafting_table), "crafting_table");
    blocks.set(key(tip), "water");
    blocks.set(key({ ...tip, y: 15 }), "stone");
    blocks.set(key({ ...bank, y: 16 }), "stone");
    blocks.set(key(face), "stone");
    Object.assign(stock, {
      iron_helmet: 1,
      iron_chestplate: 1,
      iron_leggings: 1,
      iron_boots: 1,
      iron_pickaxe: 1,
      iron_axe: 1,
      iron_shovel: 1,
      iron_hoe: 1,
      shield: 1,
      raw_iron: 16,
      torch: 81,
      bread: 12,
    });
    store.writeRoom(state);
    let position = start;
    const room = new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position }) },
      agent,
    );
    const held = {
      ...v,
      self: {
        ...v.self,
        equipment: {
          hand: v.self.inventory[0],
          "off-hand": { ...v.self.inventory[0], name: "shield" },
        },
      },
    } as PlayerBodyObservation;
    const plan = () => room.provision(held, () => false);
    if (mode === "returned") {
      // eslint-disable-next-line @typescript-eslint/dot-notation
      const trip = room["provisioner"]["prospect"];
      trip.resumeLevel({ ...w.context(), position: tip }, chest);
      trip.recordResult(
        { phase: "帰還", returning: true, survey: chest },
        true,
      );
    }
    const lower = plan();
    expect(lower).toMatchObject({ survey: tip, returning: false });
    if (!lower) throw Error();
    const wet = { ...held, self: { ...held.self, inWater: true } };
    await room.supply(
      lower,
      async () => {
        position = tip;
        return wet;
      },
      () => true,
    );
    const exit = room.provision(wet, () => false);
    expect(exit?.op).toMatchObject({
      kind: "move_to",
      position: { x: 12.5, y: 17, z: 0.5 },
    });
    if (!exit) throw Error();
    await room.supply(
      exit,
      async () => {
        position = bank;
        return held;
      },
      () => true,
    );
    expect(plan()?.op).toEqual({ kind: "dig", position: face });
  },
);

it("continues gathering at an established iron mine after the last equipment upgrade", () => {
  const { store, state, stock, w, agent, v } = relayWorkshop();
  if (!state.experience) throw Error();

  const end = { x: 7, y: 24, z: 1 };
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: end.y, line: 1, alongX: true, low: 7, high: 12 },
  ];
  const equipped = {
    ...v,
    self: {
      ...v.self,
      equipment: {
        ...v.self.equipment,
        "off-hand": {
          name: "shield",
          count: 1,
          durability: 100,
          slot: 45,
          metadata: 0,
          itemId: 1,
          customName: null,
          maxDurability: 336,
          enchantments: [],
        },
      },
    },
  };
  Object.assign(stock, {
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
    iron_boots: 1,
    iron_pickaxe: 1,
    iron_axe: 1,
    iron_shovel: 1,
    iron_hoe: 1,
    shield: 1,
    raw_iron: 32,
  });
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).toMatchObject({ survey: end });
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBe(1);
  const stranded = roomSchema.parse(state);
  if (!stranded.experience) throw Error();
  delete stranded.experience.depart;
  store.writeRoom(stranded);
  const underground = new ControlRoom(
    store,
    { ...w, context: () => ({ ...w.context(), position: end }) },
    agent,
  );
  underground.provision(equipped, () => false);
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBeGreaterThan(
    1,
  );
  const choose = () => {
    store.writeRoom(state);
    return new ControlRoom(store, w, agent).provision(equipped, () => false);
  };
  stock.torch = 27;
  stock.coal = 3;
  expect(choose()).toMatchObject({
    input: { ore: "raw_iron", fuel: "coal", count: 8, units: 1 },
  });
  delete stock.coal;
  stock.birch_log = 5;
  stock.birch_planks = 2;
  expect(choose()).toMatchObject({
    input: { ore: "raw_iron", fuel: "birch_planks", count: 3, units: 2 },
  });
  delete stock.birch_planks;
  expect(choose()?.op).toMatchObject({ kind: "craft", item: "birch_planks" });
  stock.birch_log = 1;
  expect(choose()).toMatchObject({ survey: end });
  delete stock.birch_log;
  stock.coal = 3;
  stock.iron_ingot = 8;
  expect(choose()).toMatchObject({ survey: end });
  delete stock.iron_ingot;
  stock.raw_iron = 23;
  expect(choose()).toMatchObject({ survey: end });
  stock.raw_iron = 32;
  stock.torch = 16;
  stock.coal = 1;
  if (!state.relay) throw Error();
  state.landmarks = {
    home: state.relay.chest,
    bed: state.relay.entry,
    respawn: state.relay.entry,
  };
  const low = { ...end, y: 16 };
  state.experience.passage = {
    origin: low,
    dx: 1,
    dz: 0,
    at: Date.now(),
    walked: true,
    walkedTo: 2,
    refill: [{ ...low, x: 9 }],
  };
  state.relay.stay = { depart: 1, probes: state.experience.probes };
  state.experience.galleries = [
    { y: 16, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).toMatchObject({ survey: low });
  const returned = roomSchema.parse(state);
  if (!returned.experience || !returned.relay) throw Error();
  delete returned.experience.depart;
  delete returned.experience.descended;
  const resume = () => {
    store.writeRoom(returned);
    const action = new ControlRoom(store, w, agent).provision(
      equipped,
      () => false,
    );
    return {
      action,
      depart: roomSchema.parse(store.readRoom()).experience?.depart,
    };
  };
  const resumed = resume();
  expect(resumed.action).toMatchObject({ survey: low });
  expect(resumed.depart).toBeGreaterThan(1);
  // The bed and replacement chest are away from the old bench. The
  // original chest and furnace were lost, but the gallery still exists.
  const displaced = roomSchema.parse(returned);
  stock.raw_iron = 19;
  if (!displaced.relay) throw Error();
  const bed = { ...origin, x: -10, y: origin.y - 1 };
  const chest = { ...origin, x: -5, y: origin.y - 1 };
  displaced.landmarks = { home: chest, bed, respawn: bed };
  const old = displaced.relay;
  const world = {
    ...w,
    block: (p: Point) =>
      key(p) === key(chest)
        ? "chest"
        : key(p) === key(old.crafting_table)
          ? "crafting_table"
          : "air",
    context: () => ({ ...w.context(), position: bed }),
  };
  const wake = () => {
    store.writeRoom(displaced);
    const room = new ControlRoom(store, world, agent);
    expect(room.provision(equipped, () => false, "preview")).toMatchObject({
      survey: low,
    });
    expect(
      roomSchema.parse(store.readRoom()).experience?.depart,
    ).toBeUndefined();
    return room.provision(equipped, () => false);
  };
  expect(wake()).toMatchObject({ survey: low, op: { kind: "move_to" } });
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBeGreaterThan(
    1,
  );
  stock.raw_iron = 32;
  expect(wake()).toMatchObject({ survey: low });
  displaced.locks = ["move_to"];
  store.writeRoom(displaced);
  expect(
    new ControlRoom(store, world, agent).provision(equipped, () => false)?.op
      ?.kind,
  ).not.toBe("move_to");
  displaced.locks = [];
  old.visits = 0;
  store.writeRoom(displaced);
  new ControlRoom(store, world, agent).provision(equipped, () => false);
  expect(roomSchema.parse(store.readRoom()).experience?.depart).toBeUndefined();
  stock.raw_iron = 32;
  returned.relay.visits = 0;
  expect(resume().depart).toBeUndefined();
  returned.relay.visits = 1;
  delete stock.iron_pickaxe;
  expect(resume().depart).toBeUndefined();
  stock.iron_pickaxe = 1;
  stock.raw_iron = 128;
  expect(resume().depart).toBeUndefined();
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).not.toMatchObject({ survey: low });
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: end.y, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  expect(
    new ControlRoom(store, w, agent).provision(equipped, () => false),
  ).not.toMatchObject({ survey: end });
});

it("sources handles instead of pursuing excess stone when the last pick breaks", () => {
  const { store, agent, stock, w, v, blocks } = relayWorkshop();
  delete stock.stone_pickaxe;
  delete stock.coal;
  stock.raw_iron = 26;
  stock.cobblestone = 319;
  stock.wooden_pickaxe = 1;
  delete stock.torch;
  delete stock.bread;
  const root = { ...origin, x: 12, y: 78 };
  blocks.set(key({ ...root, y: 77 }), "grass_block");
  blocks.set(key(root), "birch_log");
  blocks.set(key({ ...root, y: 79 }), "birch_leaves");
  const fresh = {
    ...v,
    self: { ...v.self, inventory: [] },
    perception: {
      ...v.perception,
      nearbyDroppedItems: {
        entities: [
          {
            id: 8,
            distance: 1,
            droppedItem: { name: "cobblestone", count: 1 },
            position: { ...origin, dimension: "overworld" },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  expect(
    new ControlRoom(
      store,
      { ...w, baseChests: () => [], trees: () => [root] },
      agent,
    ).provision(fresh, () => false),
  ).toMatchObject({ timber: root });
});

it("keeps the first timber detour on its own timer when another pair repeats", () => {
  const { store, state, agent, stock, w, blocks } = relayWorkshop();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  if (!state.experience) throw Error();
  delete stock.stone_pickaxe;
  delete stock.raw_iron;
  delete stock.coal;
  const root = { x: 14, y: 78, z: 0 };
  const via = { x: 7, y: 60, z: 0 };
  blocks.set(key(root), "birch_log");
  blocks.set(key({ ...root, y: 77 }), "grass_block");
  blocks.set(key({ ...root, y: 79 }), "birch_leaves");
  const direct = move(origin, "", 0.45).op;
  if (!direct) throw Error();
  for (const t of [now - 3000, now - 2000])
    recordWork(state, w, w.context(), direct, false, t);
  state.experience.supply = {
    moves: [],
    last: now,
    hold: "timber/11/60/0",
    until: now + 100000,
    previous: [{ key: address("timber", via), until: now + 10000 }],
  };
  store.writeRoom(state);
  const world = {
    ...w,
    baseChests: () => [],
    context: () => ({ ...w.context(), position: { x: 0.5, y: 60, z: 0.5 } }),
    trees: () => [root],
    safeApproach: () => true,
    timberRoute: () => ({ target: root, via }),
  };
  const plan = () =>
    new ControlRoom(store, world, agent).provision(view, () => false);
  expect(plan()?.timber).toBeUndefined();
  clock.mockReturnValue(now + 10000);
  expect(plan()?.timber).toEqual(root);
});

it.each([
  "failed",
  "interrupted",
  "successful",
  "death",
  "different life",
  "unrecorded",
  "cooldown",
  "respawn",
  "recovery",
  "stale success",
] as const)("records missed timber climbs (%s)", async (mode) => {
  const { store, state, agent, stock, w, blocks } = relayWorkshop();
  const e = state.experience;
  if (!e || !state.relay) throw Error("missing workshop");
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  onTestFinished(() => clock.mockRestore());
  delete stock.stone_pickaxe;
  delete stock.raw_iron;
  delete stock.coal;
  const root = { x: 14, y: 78, z: 0 };
  const via = { x: 7, y: 60, z: 0 };
  const timber = address("timber", via);
  blocks.set(key(root), "birch_log");
  blocks.set(key({ ...root, y: 77 }), "grass_block");
  blocks.set(key({ ...root, y: 79 }), "birch_leaves");
  // Only the initial waypoint predates the recorded operations below.
  e.supply = { moves: [timber], last: start - 1000, hold: "", until: 0 };
  store.writeRoom(state);
  let position = { ...via, x: 7.5, z: 0.5 };
  let health = 20;
  const world = {
    ...w,
    baseChests: () => [],
    context: () => ({ ...w.context(), position, health }),
    trees: () => [root],
    safeApproach: () => true,
    timberRoute: () => ({ target: root, via }),
  };
  let room = new ControlRoom(store, world, agent);
  const plan = () => room.provision(view, () => false);
  const experience = () => roomSchema.parse(store.readRoom()).experience;
  const perform = async (id: string, result: typeof mode) => {
    const action = plan();
    if (action?.op?.kind !== "move_to") throw Error("missing approach");
    if (id === "outbound") {
      expect(action.timber).toEqual(root);
      expect(address("timber", action.op.position)).toBe(timber);
    } else {
      expect(action.phase).toBe("採掘具の木材調達へ前線を経由");
      expect(action.op.position).toEqual({ x: 0.5, y: 70, z: 0.5 });
    }
    let dispatched = false;
    await room.supply(
      action,
      async (operation, phase) => {
        if (operation.kind !== "move_to") throw Error("unexpected operation");
        dispatched = true;
        const arrived = result === "successful" || result === "stale success";
        const before = {
          source: "minecraft" as const,
          observedAt: new Date(Date.now()).toISOString(),
          dimension: "overworld",
          position,
          health,
          food: 20,
          yaw: null,
          pitch: null,
          oxygen: null,
          inWater: false,
          inLava: false,
          onFire: false,
          suffocating: false,
          sleeping: false,
        };
        position = arrived ? operation.position : { ...position, x: 3.5 };
        if (result === "death") health = 0;
        if (result !== "unrecorded") {
          if (result === "respawn") room.life("死亡", true);
          const active = { operationId: id, operation, expectedOutcome: phase };
          store.save({ activeOperation: active });
          store.recordOutcome({
            ...active,
            status: arrived
              ? "successful"
              : result === "failed"
                ? "failed"
                : "interrupted",
            summary: phase,
            bodyEvidence: {
              source: "body_result",
              startedAt: before.observedAt,
              completedAt: before.observedAt,
              sameLife: result !== "different life" && result !== "death",
              recoveryRequired: result === "recovery",
              reasonCode: null,
              before,
              after: { ...before, position, health },
            },
          });
        }
        return result === "successful" || result === "death" ? view : null;
      },
      () => true,
    );
    expect(dispatched).toBe(true);
  };
  await perform("first-climb", "failed");
  const moves = experience()?.supply?.moves;
  expect(moves).toEqual([timber, address("timber-relay", state.relay.work)]);
  clock.mockReturnValue(start + 1000);
  await perform("outbound", "successful");
  expect(experience()?.supply?.moves).toEqual([...(moves ?? []), timber]);
  // Recreate the planner to clear the in-memory move cooldown and timber
  // trip. Both the first work miss and the alternating legs must survive.
  const retry = start + (mode === "cooldown" ? 61000 : 2000);
  clock.mockReturnValue(retry);
  if (mode !== "cooldown") room = new ControlRoom(store, world, agent);
  await perform("second-climb", mode);
  const saved = experience();
  if (mode === "respawn") {
    expect(saved?.result).toBe("死亡・再照合");
    expect(saved?.supply).toBeUndefined();
  }
  if (mode !== "failed" && mode !== "interrupted" && mode !== "cooldown") {
    expect(saved?.supply?.hold).not.toBe(timber);
    return;
  }
  expect(saved?.supply).toMatchObject({
    moves: [],
    hold: timber,
    until: retry + 120000,
  });
  // Two confirmed misses keep the climb unavailable for longer than
  // the timber hold. Its expiry alone should release this waypoint.
  clock.mockReturnValue(retry + 119999);
  expect(plan()?.timber).toBeUndefined();
  expect(room.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({ detail: "資材を得ずに往復した中継点を見送り" }),
  );
  clock.mockReturnValue(retry + 120000);
  room = new ControlRoom(store, world, agent);
  expect(plan()).toMatchObject({
    timber: root,
    op: { kind: "move_to", position: { x: 7.5, y: 60, z: 0.5 } },
  });
});

it.each([
  "work",
  "raised entry",
  "blocked lid",
  "approaching",
  "on chest",
  "above chest",
  "blocked",
  "craft",
  "one stick",
  "wooden pick",
  "move_to",
  "open_window",
  "empty",
] as const)(
  "relay rekit after respawn uses the local stone supply (%s)",
  async (mode) => {
    const { store, blocks, world, agent, state } = setup();
    const work = { x: 0, y: 26, z: 0 };
    const chest = { ...work, z: -1 };
    const table = { ...work, z: 1 };
    const entry = { ...work, x: -1 };
    const home = { ...work, y: 80 };
    for (const p of [work, entry, chest, table])
      blocks.set(key({ ...p, y: 25 }), "stone");
    blocks.set(key(chest), "chest");
    blocks.set(key(table), "crafting_table");
    const s = state();
    const cache = { at: Date.now(), stock: { cobblestone: 1070 } };
    s.landmarks = { home, respawn: home };
    s.experience = initialExperience("overworld", 1);
    s.relay = {
      dimension: "overworld",
      work,
      entry,
      chest,
      crafting_table: table,
      placed: ["chest", "crafting_table"],
      visits: 1,
      stay: { depart: 1, probes: 2 },
      cache,
    };
    s.storageMemory = [
      { ...cache, dimension: "overworld", position: chest, space: {} },
    ];
    if (mode === "move_to" || mode === "open_window" || mode === "craft")
      s.locks.push(mode);
    if (mode === "blocked") blocks.set(key({ ...work, y: 27 }), "stone");
    if (mode === "raised entry") {
      s.experience.depart = Date.now();
      blocks.set(key(entry), "cobblestone");
      blocks.set(key({ ...entry, y: 25 }), "air");
      blocks.set(key(work), "torch");
      const upper = { ...chest, y: 27 };
      s.storageMemory.push({
        dimension: "overworld",
        position: upper,
        at: Date.now(),
        stock: {},
        space: {},
      });
      blocks.set(key(upper), "chest");
      s.extraChests = [
        { dimension: "overworld", anchor: chest, position: upper },
      ];
    }
    const returning = mode === "blocked lid" || mode === "approaching";
    if (returning) {
      blocks.set(key({ ...chest, y: 27 }), "stone");
      s.experience.depart = Date.now() - 10000;
      s.experience.sites = [
        {
          key: "home/return",
          at: Date.now(),
          visits: 1,
          dry: 1,
          cost: 1,
          food: 0,
          wear: 0,
          gained: 0,
          retry: 0,
          result: "未到達",
        },
      ];
    }
    store.writeRoom(s);
    const stock: Record<string, number> = returning
      ? { wooden_pickaxe: 1, torch: 8 }
      : {
          stick: mode === "one stick" ? 1 : 2,
          spruce_log: 2,
          cooked_beef: 3,
          torch: 8,
        };
    if (mode === "craft") stock.cobblestone = 3;
    if (mode === "raised entry") delete stock.cooked_beef;
    if (mode === "wooden pick" || mode === "raised entry")
      stock.wooden_pickaxe = 1;
    const center = { x: 0.5, y: 26, z: 0.5 };
    const above =
      mode === "on chest" ||
      mode === "above chest" ||
      mode === "move_to" ||
      mode === "blocked";
    let position = above
      ? { x: 0.5, y: mode === "above chest" ? 27.766 : 26.875, z: -0.5 }
      : center;
    if (mode === "approaching") position = { ...center, x: -2.5 };
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, stock }),
        visibleFloor: () => true,
        blockLight: () => 10,
        baseChests: () => [],
        craftingTables: () => [table],
        recipe: survey.recipe.bind(survey),
      },
      agent,
    );
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          position,
          inventory: Object.entries(stock).map(([name, count], i) => ({
            name,
            count,
            slot: i + 9,
            ...(name === "wooden_pickaxe" ? { durability: 50 } : {}),
          })),
        },
      }) as unknown as PlayerBodyObservation;
    const plan = () => room.provision(observe(), () => false);
    if (returning) {
      const step = plan();
      const destination = {
        kind: "move_to",
        position: center,
      };
      if (mode === "approaching") expect(step?.op).toMatchObject(destination);
      else {
        expect(step?.op).not.toEqual(expect.objectContaining(destination));
        expect(step?.op?.kind).not.toBe("open_window");
      }
      return;
    }
    if (mode === "move_to" || mode === "open_window" || mode === "craft") {
      expect(plan()?.op?.kind).not.toBe(mode);
      return;
    }
    if (mode === "blocked") {
      const step = plan();
      expect(step?.op).not.toEqual(
        expect.objectContaining({ kind: "move_to", position: center }),
      );
      return;
    }
    if (above) {
      const step = plan();
      expect(step?.op).toMatchObject({ kind: "move_to", position: center });
      if (!step) throw Error();
      await room.supply(
        step,
        async () => {
          position = center;
          return observe();
        },
        () => true,
      );
    }
    // The live chest may be checked before or after preparing sticks.
    const prepare = () => {
      let action = plan();
      if (mode !== "one stick") return action;
      if (action?.op?.kind === "craft" && action.op.item === "spruce_planks") {
        Object.assign(stock, { spruce_log: 1, spruce_planks: 4 });
        action = plan();
      }
      if (action?.op?.kind === "craft" && action.op.item === "stick") {
        expect(stock.spruce_planks).toBe(4);
        Object.assign(stock, { spruce_planks: 2, stick: 5 });
        action = plan();
      }
      return action;
    };
    const take = prepare();
    expect(take).toMatchObject({
      op: { kind: "open_window", target: { position: chest } },
      take: { item: "cobblestone", count: 3 },
    });
    if (!take) throw Error();
    const ops: string[] = [];
    let stone = mode === "empty" ? 0 : 1070;
    await room.supply(
      take,
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "window_close") return observe();
        if (op.kind === "window_transfer") {
          expect(op).toMatchObject({
            direction: "window_to_inventory",
            item: "cobblestone",
            count: 3,
          });
          stone -= op.count;
          stock.cobblestone = op.count;
        }
        return {
          ...observe(),
          window: {
            id: 1,
            type: "minecraft:generic_9x3",
            selectedItem: null,
            inventoryStart: 27,
            inventoryEnd: 63,
            slots: Array.from({ length: 63 }, (_, i) =>
              stone > i * 64
                ? { name: "cobblestone", count: Math.min(64, stone - i * 64) }
                : null,
            ),
          },
        } as unknown as PlayerBodyObservation;
      },
      () => true,
    );
    const craft = { kind: "craft", item: "stone_pickaxe" };
    if (mode === "empty") {
      expect(ops).toEqual(["open_window", "window_close"]);
      expect(plan()?.op).not.toEqual(expect.objectContaining(craft));
    } else {
      expect(ops).toEqual(["open_window", "window_transfer", "window_close"]);
      expect(prepare()?.op).toMatchObject(craft);
      if (mode === "one stick") expect(stock.stick).toBe(5);
    }
  },
);

it("restocks at a visited workshop after the previous stay expires", () => {
  const { store, state, stock, w, agent, v } = relayWorkshop();
  if (!state.relay || !state.experience) throw Error();
  state.relay.stay = { depart: 1, probes: 2 };
  state.experience.depart = Date.now();
  state.relay.cache = {
    at: 1,
    stock: { bread: 4, torch: 16, cobblestone: 64 },
  };
  store.writeRoom(state);
  delete stock.stone_pickaxe;
  delete stock.raw_iron;
  delete stock.torch;
  delete stock.coal;
  stock.wooden_pickaxe = 1;
  stock.bread = 1;
  expect(
    new ControlRoom(store, w, agent).provision(v, () => false),
  ).toMatchObject({
    op: { kind: "open_window", target: { position: state.relay.chest } },
  });
});

it("uses the relay furnace when only a wooden pick remains on an iron trip", () => {
  const { store, state, stock, w, agent, v, furnace } = relayWorkshop();
  if (!state.experience) throw Error();
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: 24, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  stock.raw_iron = 41;
  Object.assign(stock, {
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
    iron_boots: 1,
  });
  stock.torch = 5;
  delete stock.coal;
  stock.birch_planks = 2;
  const plan = (name: string) =>
    new ControlRoom(store, w, agent).provision(
      {
        ...v,
        self: {
          ...v.self,
          inventory: v.self.inventory.map((item) => ({ ...item, name })),
        },
      },
      () => false,
    );
  expect(plan("stone_pickaxe") ?? {}).not.toHaveProperty("furnace");
  delete stock.stone_pickaxe;
  stock.wooden_pickaxe = 1;
  expect(plan("wooden_pickaxe")).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 3, units: 2, fuel: "birch_planks" },
  });
  stock.raw_iron = 23;
  expect(plan("wooden_pickaxe") ?? {}).not.toHaveProperty("furnace");
});

it.each([
  "unchanged",
  "late",
  "materials",
  "removed",
  "pending",
  "restocked",
  "unrelated",
])(
  "replans a missed table craft using the live inventory and table (%s)",
  async (variant) => {
    vi.useFakeTimers();
    try {
      const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
      if (!state.relay || !state.experience) throw Error();
      state.relay.cache = { at: Date.now(), stock: {} };
      state.relay.stay = { depart: 1, probes: 2 };
      state.experience.depart = Date.now();
      state.storageMemory = [
        {
          position: state.relay.chest,
          dimension: "overworld",
          at: Date.now(),
          stock: {},
          space: {},
        },
      ];
      store.writeRoom(state);
      delete stock.raw_iron;
      delete stock.stone_pickaxe;
      Object.assign(stock, { stick: 2, cobblestone: 6, torch: 24 });
      const room = new ControlRoom(
        store,
        {
          ...w,
          recipe: (item) =>
            item === "stone_pickaxe"
              ? {
                  input: { stick: 2, cobblestone: 3 },
                  table: true,
                  count: 1,
                  missing: Math.max(0, 2 - (stock.stick ?? 0)),
                }
              : undefined,
        },
        agent,
      );
      const plan = () => room.provision(v, () => false);
      const first = plan();
      if (!first || first.op?.kind !== "craft") throw Error(first?.phase);
      expect(first.op.item).toBe("stone_pickaxe");
      const snapshot = store.snapshot.bind(store);
      let calls = 0;
      vi.spyOn(store, "snapshot").mockImplementation(() => {
        const live = snapshot();
        if (!calls) return live;
        return {
          ...live,
          lastOutcome: {
            operationId: String(calls),
            operation: first.op,
            status: "unverified",
            bodyEvidence: {
              sameLife: true,
              recoveryRequired: variant === "pending",
            },
          },
        } as typeof live;
      });
      const execute = async () => {
        calls++;
        if (variant === "materials") stock.stick = 0;
        if (variant === "removed" && state.relay)
          blocks.delete(key(state.relay.crafting_table));
        return null;
      };
      await room.supply(first, execute, () => true);
      vi.advanceTimersByTime(2100);
      if (variant === "unrelated") stock.dirt = 1;
      if (variant === "late") stock.stone_pickaxe = 1;
      expect(plan()?.op).not.toEqual(first.op);
      expect(calls).toBe(1);
      if (variant === "restocked" || variant === "unchanged") {
        if (variant === "restocked") stock.stick = 4;
        else vi.advanceTimersByTime(60000);
        const renewed = plan();
        expect(renewed?.op).toEqual(first.op);
        if (!renewed) throw Error();
        stock.stone_pickaxe = 1;
        await room.supply(renewed, execute, () => true);
        expect(calls).toBe(1);
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps the relay furnace ahead of a drop three blocks below its floor", () => {
  const { store, state, stock, w, agent, v, furnace } = relayWorkshop();
  state.landmarks = { home: { ...origin, y: 86, x: 40 } };
  store.writeRoom(state);
  stock.torch = 32;
  const room = new ControlRoom(store, w, agent);
  const plan = (dy: number) =>
    room.provision(
      {
        ...v,
        perception: {
          ...v.perception,
          nearbyDroppedItems: {
            entities: [
              {
                id: 23,
                position: {
                  ...origin,
                  x: 2,
                  y: origin.y + dy,
                  dimension: "overworld",
                },
                distance: Math.hypot(2, dy),
                droppedItem: { name: "raw_iron", count: 1 },
              },
            ],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  expect(plan(-10)).toMatchObject({ furnace });
  expect(plan(0)?.op).toEqual({ kind: "collect_item", entityId: 23 });
  expect(plan(-1.5)?.op?.kind).toBe("collect_item");
  expect(plan(-1.6)).toMatchObject({ furnace });
  expect(plan(-3)).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 8 },
  });
  // A short burn leaves less than another batch at the same furnace.
  stock.raw_iron = 23;
  stock.iron_ingot = 1;
  delete stock.coal;
  expect(plan(-3)?.op?.kind).not.toBe("collect_item");
  expect(plan(0)?.op?.kind).toBe("collect_item");
  stock.raw_iron = 0;
  stock.iron_ingot = 0;
  expect(plan(-3)?.op?.kind).toBe("collect_item");
});

it.each([
  "rock",
  "equip",
  "open",
  "zone",
  "reserved",
  "lava",
  "ceiling",
  "built",
  "no tool",
  "dig",
  "place",
  "short",
  "changed",
  "missing",
] as const)(
  "expands into a single rear recess at a tight relay (%s)",
  async (mode) => {
    const { store, state, blocks, stock, w, agent, v, furnace } =
      relayWorkshop();
    state.landmarks = { home: { ...origin, y: 100 } };
    const p = { ...origin, x: 1, y: origin.y + 1 };
    const back = { ...p, x: 2 };
    for (const q of [
      p,
      back,
      { ...p, y: p.y + 1 },
      { ...p, y: p.y - 1 },
      { ...p, z: -1 },
      { ...p, z: 1 },
    ])
      blocks.set(key(q), "stone");
    Object.assign(stock, {
      furnace: 1,
      coal: mode === "short" ? 1 : 3,
      torch: 32,
    });
    if (mode === "open") blocks.delete(key(p));
    if (mode === "built") blocks.set(key(p), "stone_bricks");
    if (mode === "lava") blocks.set(key(back), "lava");
    if (mode === "ceiling") blocks.set(key({ ...p, y: p.y + 1 }), "gravel");
    if (mode === "zone")
      state.zones.push({
        id: 1,
        kind: "protect",
        dimension: "overworld",
        a: p,
        b: p,
      });
    if (mode === "reserved")
      state.jobs.push({
        id: ++state.seq,
        dimension: "overworld",
        title: "Wall",
        goal: "Clear",
        intent: { kind: "clear", a: p, b: p },
        priority: 1,
        schedule: { when: "now" },
        deadline: null,
        status: "waiting",
        phase: "Wall",
        next: 0,
        cursor: 0,
        tries: 0,
        start: 0,
        urgent: false,
        approved: [],
        skipped: [],
        cycles: 0,
        matched: 0,
        triggered: false,
      });
    if (mode === "dig" || mode === "place") state.locks.push(mode);
    store.writeRoom(state);
    const equipped = {
      ...v,
      self: {
        ...v.self,
        inventory: mode === "no tool" ? [] : v.self.inventory,
        equipment:
          mode === "equip" || mode === "no tool"
            ? {}
            : { hand: v.self.inventory[0] },
      },
    } as PlayerBodyObservation;
    const room = new ControlRoom(
      store,
      { ...w, ironSites: () => [furnace] },
      agent,
    );
    const next = () => room.provision(equipped, () => false);
    const first = next();
    if (first && "inspect" in first) first.inspect(undefined);
    const step = first && "inspect" in first ? next() : first;
    if (mode === "equip")
      expect(step?.op).toMatchObject({ kind: "equip", item: "stone_pickaxe" });
    else if (mode === "open")
      expect(step?.op).toMatchObject({
        kind: "place",
        item: "furnace",
        position: p,
      });
    else if (mode === "rock" || mode === "changed" || mode === "missing") {
      expect(step?.op).toMatchObject({ kind: "dig", position: p });
      if (!step) throw Error();
      if (mode === "missing") stock.furnace = 0;
      const execute = vi.fn(
        async (
          _op: unknown,
          _phase: unknown,
          _expected: unknown,
          guard?: () => boolean,
        ) => {
          expect(guard?.()).toBe(true);
          blocks.set(key(back), "water");
          expect(guard?.()).toBe(false);
          return null;
        },
      );
      if (mode === "changed") blocks.set(key(p), "chest");
      await room.supply(step, execute, () => true);
      expect(execute).toHaveBeenCalledTimes(mode === "rock" ? 1 : 0);
    } else
      expect(step).toMatchObject({
        furnace,
        input: { ore: "raw_iron", count: 8 },
      });
  },
);

it("uses an existing stop to process iron for missing armour before descending", () => {
  const { store, state, stock, w, agent, v, furnace } = relayWorkshop();
  if (!state.experience) throw Error();
  state.landmarks = { home: { ...origin, y: 78, x: 40 } };
  state.experience.galleries = [
    { y: 24, line: 1, alongX: true, low: 7, high: 12 },
  ];
  store.writeRoom(state);
  Object.assign(stock, { iron_chestplate: 1, iron_leggings: 1, raw_iron: 31 });
  const next = () => new ControlRoom(store, w, agent).provision(v, () => false);
  expect(next()).toMatchObject({
    furnace,
    input: { ore: "raw_iron", count: 8, units: 1, fuel: "coal" },
  });
  stock.raw_iron = 23;
  expect(next() ?? {}).not.toHaveProperty("furnace");
  stock.raw_iron = 64;
  stock.iron_ingot = 9;
  expect(next() ?? {}).not.toHaveProperty("furnace");
});

it.each(["near", "far", "coal", "spent", "lost", "blocked"] as const)(
  "rechecks workshop fuel beyond the first waypoint (%s)",
  async (variant) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    state.landmarks = { home: { ...origin, y: 86, x: 70 } };
    store.writeRoom(state);
    Object.assign(stock, { iron_ingot: 1, raw_iron: 30, stick: 1 });
    delete stock.coal;
    const root = { ...origin, x: variant === "far" ? 28 : 12, y: 78 };
    const via = { ...origin, x: 10 };
    let position = origin;
    blocks.set(key({ ...root, y: 77 }), "grass_block");
    blocks.set(key(root), "birch_log");
    blocks.set(key({ ...root, y: 79 }), "birch_leaves");
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), position }),
        trees: () => [root],
        timberRoute: () => ({
          target: root,
          ...(position === origin ? { via } : {}),
        }),
      },
      agent,
    );
    const next = () => room.provision(v, () => false);
    const step = next();
    expect(step).toMatchObject({
      timber: root,
      op: { kind: "move_to", position: { x: 10.5 } },
    });
    if (!step) throw Error();
    await room.supply(
      step,
      async () => {
        position = { ...via, x: 10.5, z: 0.5 };
        return {
          ...v,
          self: {
            ...v.self,
            position: { ...position, dimension: w.context().dimension },
          },
        };
      },
      () => true,
    );
    if (variant === "coal") stock.coal = 1;
    if (variant === "spent") stock.raw_iron = 23;
    if (variant === "lost") blocks.set(key(root), "air");
    if (variant === "blocked")
      blocks.set(key({ ...origin, x: 1, z: -1 }), "air");
    const leg = next();
    if (variant !== "near" && variant !== "far") {
      expect(leg?.timber).toBeUndefined();
      return;
    }
    expect(leg).toMatchObject({
      timber: root,
      op: { kind: "move_to", position: { x: root.x + 0.5 } },
    });
  },
);

it("sources workshop fuel for armour even with spare picks and uses local supplies first", () => {
  const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
  state.landmarks = { home: { ...origin, y: 86, x: 40 } };
  store.writeRoom(state);
  Object.assign(stock, { iron_ingot: 1, raw_iron: 30, stick: 1 });
  delete stock.coal;
  const root = { ...origin, x: 12, y: 78 };
  blocks.set(key({ ...root, y: 77 }), "grass_block");
  blocks.set(key(root), "birch_log");
  blocks.set(key({ ...root, y: 79 }), "birch_leaves");
  const next = () =>
    new ControlRoom(store, { ...w, trees: () => [root] }, agent).provision(
      v,
      () => false,
    );
  expect(next()).toMatchObject({ timber: root });
  stock.birch_log = 1;
  expect(next()).toMatchObject({ op: { kind: "craft", item: "birch_planks" } });
  delete stock.birch_log;
  stock.raw_iron = 23;
  expect(next() ?? {}).not.toHaveProperty("timber");
});

it.each([
  [23, "cobblestone", false],
  [14, "cobblestone", false],
  [3, "cobblestone", true],
  [23, "coal", true],
] as const)(
  "checks carried stone before chasing loose cobblestone (%i, %s)",
  (count, name, pickup) => {
    const { store, agent, stock, w, v, state } = relayWorkshop();
    state.landmarks = { home: { ...origin, y: 86 } };
    store.writeRoom(state);
    stock.cobblestone = count;
    stock.raw_iron = 3;
    const position = { ...origin, y: 32 };
    const world = { ...w, context: () => ({ ...w.context(), position }) };
    const observed = {
      ...v,
      perception: {
        ...v.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 12,
              distance: 3,
              position: {
                ...position,
                x: position.x + 3,
                dimension: "overworld",
              },
              droppedItem: { name, count: 1 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const step = new ControlRoom(store, world, agent).provision(
      observed,
      () => false,
    );
    expect(step?.op?.kind === "collect_item").toBe(pickup);
  },
);

it.each([
  "gain",
  "unchanged",
  "death",
  "pending",
  "interrupted",
  "coal",
  "missing",
  "dimension",
] as const)(
  "records iron balance separately from an unsuccessful pickup (%s)",
  async (variant) => {
    const { store, stock, w, v, agent } = relayWorkshop();
    stock.raw_iron = 20;
    let done = false;
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({
          ...w.context(),
          dimension:
            done && variant === "dimension" ? "the_nether" : "overworld",
        }),
      },
      agent,
    );
    const observed = {
      ...v,
      perception: {
        ...v.perception,
        nearbyDroppedItems: {
          entities: [
            {
              id: 17,
              distance: 1,
              position: { ...origin, dimension: "overworld" },
              droppedItem: {
                name: variant === "coal" ? "coal" : "raw_iron",
                count: 1,
              },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    const step = room.provision(observed, () => false);
    if (step?.op?.kind !== "collect_item") throw Error("expected pickup");
    const snapshot = store.snapshot.bind(store);
    vi.spyOn(store, "snapshot").mockImplementation(() => {
      const live = snapshot();
      if (!done) return live;
      return {
        ...live,
        lastOutcome: {
          operationId: "attempt",
          operation: step.op,
          status: variant === "interrupted" ? "interrupted" : "failed",
          bodyEvidence:
            variant === "missing"
              ? undefined
              : {
                  sameLife: variant !== "death",
                  recoveryRequired: variant === "pending",
                },
        },
      } as typeof live;
    });
    await room.supply(
      step,
      async () => {
        done = true;
        if (variant !== "unchanged") stock.raw_iron = 21;
        return null;
      },
      () => true,
    );
    const exp = roomSchema.parse(store.readRoom()).experience;
    expect(exp?.result).toBe(variant === "gain" ? "鉄の在庫増加" : "回収失敗");
    expect(exp?.sites[0]?.gained).toBe(variant === "gain" ? 1 : 0);
    expect(exp?.sites[0]?.retry).toBeGreaterThan(0);
  },
);

it.each(["missing", "equipped", "no bench", "protected", "no stone"] as const)(
  "uses the last boards for a missing pick before packing the relay (%s)",
  (mode) => {
    const { store, world, blocks, agent } = setup();
    const stock: Record<string, number> = {
      bread: 10,
      torch: 59,
      stone_axe: 1,
      stone_hoe: 1,
      stone_shovel: 1,
      stone_sword: 1,
      cobblestone: mode === "no stone" ? 2 : 3,
      birch_planks: 4,
    };
    if (mode === "equipped") stock.stone_pickaxe = 1;
    if (mode !== "no bench") blocks.set(key(target), "crafting_table");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: origin },
        zones:
          mode === "protected"
            ? [
                {
                  id: 1,
                  dimension: "overworld",
                  kind: "noUse",
                  a: target,
                  b: target,
                },
              ]
            : [],
        expedition: {
          started: 1,
          initial: 0,
          made: 68,
          used: 9,
          frequent: true,
          withdrawn: 0,
          deposited: 0,
          returned: 0,
        },
      }),
    );
    const recipes = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        recipe: recipes.recipe.bind(recipes),
      },
      agent,
    );
    const next = () => room.provision(view, () => false)?.op;
    if (mode !== "missing") {
      expect(next()).toMatchObject({ kind: "craft", item: "crafting_table" });
      return;
    }
    expect(next()).toMatchObject({ kind: "craft", item: "stick" });
    stock.stick = 4;
    stock.birch_planks = 2;
    expect(next()).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  },
);

it("reserves workshop fuel beside the bed after topping up the travel kit", () => {
  const { state, store, w, stock, agent, v } = relayWorkshop();
  state.landmarks = { home: { ...origin, y: 78 } };
  if (!state.experience) throw Error();
  state.experience.galleries = [
    { y: 25, alongX: true, line: 1, low: 4, high: 7 },
  ];
  state.expedition = {
    started: 1,
    initial: 23,
    made: 0,
    withdrawn: 0,
    used: 0,
    uncertain: 0,
    deposited: 0,
    returned: 0,
    frequent: true,
  };
  Object.assign(stock, {
    iron_chestplate: 1,
    iron_boots: 1,
    iron_leggings: 1,
    iron_helmet: 1,
    coal: 4,
    raw_iron: 32,
    stick: 8,
    torch: 23,
  });
  const near = {
    ...w,
    baseChests: () => [],
    context: () => ({
      ...w.context(),
      position: { ...origin, y: origin.y + 1, x: 3 },
    }),
    recipe: (name: string) =>
      name === "torch"
        ? { input: { stick: 1, coal: 1 }, count: 4, missing: 0, table: false }
        : undefined,
  };
  const next = () => {
    store.writeRoom(state);
    return new ControlRoom(store, near, agent).provision(v, () => false);
  };
  expect(next()?.op).toMatchObject({ kind: "craft", item: "torch" });
  stock.torch = 27;
  stock.coal = 3;
  expect(next()?.phase).toBe("前線の炉へ原料を運ぶ");
});

it.each(["ripe", "ready", "short", "reserve", "front"])(
  "uses the field yield for departure before waiting on growth (%s)",
  (variant) => {
    const { store, state, stock, w, v, agent, blocks } = relayWorkshop();
    const anchor = { ...origin, x: 2, y: 69 };
    state.garden = {
      dimension: "overworld",
      anchor,
      plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
    };
    state.provisionUntil = Date.now() + 60000;
    delete state.experience;
    if (variant !== "front") delete state.relay;
    else {
      if (!state.relay) throw Error();
      state.relay.work = { ...origin, y: 52 };
      for (const part of ["chest", "crafting_table"] as const) {
        blocks.delete(key(state.relay[part]));
        state.relay[part] = { ...state.relay[part], y: 52 };
        blocks.set(key(state.relay[part]), part);
      }
      state.landmarks = { home: { ...origin, x: 25 } };
    }
    store.writeRoom(state);
    const crop = { ...anchor, y: 70 };
    blocks.set(key(anchor), "farmland");
    blocks.set(key(crop), "wheat");
    delete stock.raw_iron;
    Object.assign(stock, {
      bread: variant === "reserve" ? 8 : 4,
      wheat: variant === "short" ? 11 : variant === "reserve" ? 9 : 15,
      wheat_seeds: 6,
      torch: 32,
    });
    const room = new ControlRoom(
      store,
      {
        ...w,
        foodCrops: () => [crop],
        cropAge: () => (variant === "ripe" ? 7 : 4),
        recipe: (item) =>
          item === "bread"
            ? { input: { wheat: 3 }, count: 1, missing: 0, table: true }
            : undefined,
      },
      agent,
    );
    const op = room.provision(v, () => false)?.op;
    if (variant === "ripe")
      expect(op).toMatchObject({ kind: "dig", position: crop });
    else if (variant === "ready")
      expect(op).toMatchObject({ kind: "craft", item: "bread" });
    else if (variant === "front")
      expect(op).toMatchObject({ kind: "move_to", position: { y: 52 } });
    else expect(op).not.toMatchObject({ kind: "craft", item: "bread" });
  },
);

it.each([0, 8])(
  "recovers locally after a stalled ore delivery but preserves an advancing climb (%i)",
  async (progress) => {
    const { state, store, blocks, w, agent, stock, furnace, v } =
      relayWorkshop();
    delete stock.stone_pickaxe;
    Object.assign(stock, {
      stick: 2,
      cobblestone: 12,
      raw_iron: 30,
      torch: 32,
    });
    state.landmarks = { home: { ...origin, y: 86 } };
    store.writeRoom(state);
    let position = { ...origin, y: 34 };
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const room = new ControlRoom(
      store,
      {
        ...w,
        context: () => ({ ...w.context(), position }),
        baseChests: () => [],
        ironSites: () => [furnace],
        recipe: survey.recipe.bind(survey),
      },
      agent,
    );
    const next = () =>
      room.provision({ ...v, self: { ...v.self, inventory: [] } }, () => false);
    const trip = next();
    expect(trip?.phase).toBe("前線の炉へ原料を運ぶ");
    if (!trip) throw Error();
    await room.supply(
      trip,
      async () => {
        position = { ...position, y: position.y + progress };
        return null;
      },
      () => true,
    );
    blocks.set(key({ ...position, x: 1 }), "crafting_table");
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 750);
    try {
      expect(next()?.op).toMatchObject(
        progress
          ? { kind: "move_to" }
          : { kind: "craft", item: "stone_pickaxe" },
      );
    } finally {
      clock.mockRestore();
    }
  },
);

it.each([
  ["repeat", 20, 20, 15, true],
  ["first", 20, 20, 15, false],
  ["hungry", 13, 20, 15, false],
  ["injured", 20, 13, 15, false],
  ["dark", 20, 20, 0, false],
  ["locked", 20, 20, 15, false],
  ["gallery", 14, 14, 8, true],
] as const)(
  "rechecks shallow relay landing (%s)",
  async (mode, food, health, torches, work) => {
    const { store, state, stock, w, agent, v, blocks } = relayWorkshop();
    const e = state.experience;
    if (!e) throw Error();
    const home = { ...origin, y: 72, x: 40 };
    state.landmarks = { home };
    const end = { x: 16, y: 21, z: 0 };
    const gallery = mode === "gallery";
    const wall = { ...end, x: 17, y: 22 };
    const workshop = state.relay;
    if (!workshop) throw Error();
    for (const p of [
      workshop.work,
      workshop.entry,
      workshop.chest,
      workshop.crafting_table,
      workshop.furnace,
    ])
      if (p) {
        const was = blocks.get(key(p));
        p.y = gallery ? 21 : 26;
        if (was) blocks.set(key(p), was);
      }
    if (mode === "locked") state.locks.push("dig");
    stock.raw_iron = 0;
    stock.bread = 0;
    stock.torch = torches;
    e.alarm = "無収穫の調査が継続";
    e.misses = 12;
    const b = readSupplies({ ...w.context(), food, health });
    for (const id of mode === "first" ? ["first"] : ["first", "prior"])
      record(
        e,
        id,
        address(gallery ? "gallery" : "stairs", end),
        "move_to",
        b,
        b,
        true,
        Date.now() - 5000,
        Date.now() - 3000,
      );
    store.writeRoom(state);
    let position = { ...end, x: 12 };
    const room = new ControlRoom(
      store,
      { ...w, context: () => ({ ...w.context(), position, food, health }) },
      agent,
    );
    const held = {
      ...v,
      self: { ...v.self, equipment: { hand: v.self.inventory[0] } },
    } as PlayerBodyObservation;
    for (let x = 12; x <= 16; x++)
      blocks.set(key({ ...end, x, y: 20 }), "stone");
    blocks.set(key(wall), "stone");
    await room.supply(
      {
        ...move(end, "調査", 0.45),
        survey: end,
        ...(gallery ? { gallery: true as const } : { stairSteps: 5 }),
        returning: false,
        restartFrom: home,
      },
      async () => {
        position = end;
        return held;
      },
      () => true,
    );
    const step = room.provision(held, () => false, "selection");
    if (work) expect(step?.op).toEqual({ kind: "dig", position: wall });
    else expect(step?.op?.kind).not.toBe("dig");
  },
);
