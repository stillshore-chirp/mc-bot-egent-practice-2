import { expect, it, vi } from "vitest";
import { roomSchema } from "../../src/control/model.js";
import { initial } from "../../src/control/outcomes.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import type { Point } from "../../src/minecraft/survey.js";

function gallery(mode = "working") {
  const home = { x: 0, y: 70, z: 0 };
  const state = roomSchema.parse({ landmarks: { home } });
  const e = initial("overworld", Date.now());
  e.alarm = "無収穫の調査が継続";
  e.depart = Date.now();
  state.experience = e;
  const c = {
    position: home,
    dimension: "overworld" as const,
    day: 1,
    tick: 500,
    food: 20,
    health: 20,
    away: true,
    rain: false,
    stock: {
      bread: mode === "food" ? 0 : 12,
      torch: 48,
      stone_pickaxe: 1,
      cobblestone: 45,
      raw_iron: mode === "ore" ? 3 : 0,
    },
  };
  const pick = {
    name: "stone_pickaxe",
    count: 1,
    durability: mode === "broken" ? 0 : 90,
  };
  const view = {
    dimension: c.dimension,
    perception: { blocks: [], entities: [], placementCandidates: [] },
    self: {
      equipment: { hand: pick },
      inventory:
        mode === "full" || mode === "tight"
          ? Array.from({ length: mode === "full" ? 36 : 34 }, (_, i) => ({
              ...pick,
              slot: i + 9,
            }))
          : [pick],
    },
  } as unknown as PlayerBodyObservation;
  if (mode === "spent") {
    c.stock.stone_pickaxe = 0;
    Object.assign(view.self, { equipment: {}, inventory: [] });
  }
  const provision = new Provisioner();
  const stores = new Stores();
  // Seed a completed descent without replacing any planning methods.
  // eslint-disable-next-line @typescript-eslint/dot-notation
  const trip = provision["prospect"];
  let chest = { ...home, x: -1 };
  let wall = true;
  const w = {
    context: () => c,
    recipe: () => undefined,
    safeApproach: (p: Point) => p.x < 24,
    visibleFloor: () => mode !== "hidden",
    blockLight: () => 10,
    baseChests: () => [chest],
    block: (p: Point) => {
      if (p.x === chest.x && p.y === chest.y && p.z === chest.z) return "chest";
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.z !== 0)
        return p.y >= height && p.z > 0 && p.z <= (wall ? 2 : 3)
          ? "air"
          : "stone";
      if (p.y < height) return "stone";
      return p.y === height && [17, 30].includes(p.x) ? "torch" : "air";
    },
  };
  const step = trip.plan(w, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("no landing");
  if (mode === "descent") {
    chest = { ...chest, z: -22 };
    c.position = { x: 5, y: 65, z: 0 };
    trip.recordResult({ ...step, survey: c.position, stairSteps: 5 }, true);
  } else {
    trip.recordResult(
      mode === "gallery" ? { ...step, gallery: true } : step,
      true,
    );
    const origin = step.survey;
    const branch = { origin, dx: 0, dz: 1 };
    trip.rememberBranch(branch, true);
    e.passage = { ...branch, walked: true, walkedTo: 2, at: Date.now() };
    c.position = { ...origin, z: 2 };
  }
  if (mode === "near") chest = { ...c.position, x: c.position.x + 2 };
  if (mode === "returning")
    trip.recordResult({ ...step, returning: true, via: true }, true);
  const next = () => provision.next(state, w, c, view, stores, () => false);
  return {
    next,
    trip,
    view,
    stores,
    provision,
    chest,
    c,
    w,
    state,
    open: () => {
      wall = false;
    },
  };
}

it.each(["working", "gallery", "descent"])(
  "keeps working from a %s landing through stock expiry",
  (mode) => {
    vi.useFakeTimers();
    try {
      const { next, stores, provision, chest, c, w, state, open } =
        gallery(mode);
      stores.refresh(state, w, c);
      stores.noteInspection(chest, c.dimension, {
        id: 1,
        title: "Chest",
        selectedItem: null,
        type: "generic_9x3",
        inventoryStart: 27,
        inventoryEnd: 63,
        slots: Array.from({ length: 63 }, () => null),
      });
      expect(stores.inspect(c)).toBeUndefined();
      vi.advanceTimersByTime(120001);
      expect(stores.inspect(c)).toBeUndefined();
      if (mode === "descent") {
        expect(next()).toMatchObject({
          op: { kind: "move_to" },
          survey: { x: 17, y: 53 },
        });
        return;
      }
      expect(next()?.op?.kind).toBe("dig");
      expect(
        provision.decisions[0]?.checks.some((r) =>
          r.detail.includes("今回の点検先なし"),
        ),
      ).toBe(true);
      open();
      expect(next()?.op).toMatchObject({
        kind: "move_to",
        position: { z: 3.5 },
      });
      c.position = { ...chest, x: 0 };
      expect(next()?.deposit).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each([1, 23, 24, 64, 85])(
  "continues a productive heading carrying %i ore",
  (n) => {
    const { c, next } = gallery("ore");
    c.stock.raw_iron = n;
    expect(next()?.op?.kind).toBe("dig");
  },
);
it("keeps digging with two free slots despite a pending stock visit", () => {
  expect(gallery("tight").next()?.op?.kind).toBe("dig");
});
it.each(["near", "food", "broken", "full", "returning", "hidden"])(
  "does not defer a stock visit for %s",
  (mode) => {
    const { next, chest } = gallery(mode);
    expect(next()).toMatchObject({
      storage: { position: chest },
      op: { kind: mode === "near" ? "open_window" : "move_to" },
    });
  },
);

it.each(["spent", "full"])(
  "uses the relay instead of speculative surface inspection with %s inventory",
  (mode) => {
    const { next, state, c, w } = gallery(mode);
    const e = state.experience;
    if (!e?.passage) throw Error("missing passage");
    e.descended = true;
    const entry = e.passage.origin;
    const work = { ...entry, z: 1 };
    const site: NonNullable<typeof state.relay> = {
      dimension: c.dimension,
      entry,
      work,
      chest: { ...work, x: work.x + 1 },
      crafting_table: { ...work, x: work.x - 1 },
      placed: ["chest", "crafting_table"],
      visits: 1,
      cache: { at: Date.now(), stock: { stick: 2 } },
    };
    state.relay = site;
    const block = w.block;
    Object.assign(w, {
      recipe: (item: string, stock: Record<string, number>) =>
        item === "stone_pickaxe"
          ? {
              input: { stick: 2, cobblestone: 3 },
              count: 1,
              table: true,
              missing: Math.max(0, 2 - (stock.stick ?? 0)),
            }
          : undefined,
      block: (p: Point) => {
        if (p.y === work.y && p.z === 1) {
          if (p.x === site.chest.x) return "chest";
          if (p.x === site.crafting_table.x) return "crafting_table";
        }
        return block(p);
      },
    });
    if (mode === "full") {
      // Leaving 32 of the 45 blocks still needs the same slot.
      expect(next()).toMatchObject({ retrace: true, survey: entry });
      c.stock.cobblestone = 65;
      expect(next()).toMatchObject({
        survey: work,
        relayEntry: entry,
        returning: false,
      });
      site.detour = e.depart;
      expect(next()).toMatchObject({ retrace: true, survey: entry });
      return;
    }
    expect(next()).toMatchObject({ retrace: true, survey: entry });
    c.position = entry;
    expect(next()).toMatchObject({
      survey: work,
      relayEntry: entry,
      returning: false,
    });
    site.cache = undefined;
    expect(next()).toMatchObject({ survey: work, returning: false });
  },
);

it.each([0, 8])(
  "only visits known surface food when relay stock is insufficient (%i loaves)",
  (bread) => {
    const { state, c, w, chest, next } = gallery("food");
    const entry = state.experience?.passage?.origin;
    if (!entry) throw Error();
    const work = { ...entry, z: 1 };
    const site = (state.relay = {
      dimension: c.dimension,
      entry,
      work,
      chest: { ...work, x: work.x + 1 },
      crafting_table: { ...work, x: work.x - 1 },
      placed: ["chest", "crafting_table"] as ("chest" | "crafting_table")[],
      visits: 1,
      cache: { at: Date.now(), stock: { bread } },
    });
    const block = w.block;
    Object.assign(w, {
      block: (p: Point) =>
        p.y === work.y && p.z === 1 && p.x === site.chest.x
          ? "chest"
          : p.y === work.y && p.z === 1 && p.x === site.crafting_table.x
            ? "crafting_table"
            : block(p),
    });
    state.storageMemory = [
      {
        position: chest,
        dimension: c.dimension,
        at: Date.now(),
        stock: { bread: 16 },
        space: {},
      },
    ];
    const plan = next();
    if (!bread)
      expect(plan).toMatchObject({
        storage: { position: chest },
        take: { item: "bread" },
      });
    else expect(plan).not.toMatchObject({ storage: { position: chest } });
  },
);

function offAxis(mode: string) {
  const fixture = gallery(mode);
  const { c, w, state, trip, chest } = fixture;
  const e = state.experience;
  const home = state.landmarks?.home;
  if (!e || !home) throw Error("missing expedition");
  const work = { x: 60, y: 26, z: 0 };
  state.relay = {
    dimension: c.dimension,
    entry: { ...work, z: -1 },
    work,
    chest: { ...work, x: 61 },
    crafting_table: { ...work, x: 59 },
    placed: ["chest", "crafting_table"],
    visits: 1,
  };
  // A productive trip cleared the alarm. The relay has no furnace.
  e.descended = true;
  e.alarm = "";
  const origin = { x: 83, y: 16, z: 0 };
  c.position = { ...origin, z: 2 };
  trip.resumeLevel(c, home);
  const branch = { origin, dx: 0, dz: 1 };
  trip.rememberBranch(branch, true);
  e.passage = { ...branch, walked: true, walkedTo: 2, at: Date.now() };
  c.position = { ...c.position, x: 84 };
  Object.assign(
    chest,
    mode === "near" ? { ...c.position, x: 86 } : { x: 6, y: 63, z: -25 },
  );
  Object.assign(c.stock, {
    raw_iron: 19,
    torch: mode === "dark" ? 0 : 186,
    stone_pickaxe: 0,
    iron_pickaxe: 1,
    iron_sword: 1,
    iron_shovel: 1,
    iron_helmet: 1,
    iron_chestplate: 1,
    iron_leggings: 1,
    iron_boots: 1,
  });
  const pick = fixture.view.self.equipment.hand;
  if (!pick) throw Error("missing pick");
  Object.assign(pick, { name: "iron_pickaxe" });
  if (mode === "food") c.food = 12;
  if (mode === "dig" || mode === "move_to") state.locks = [mode];
  const unknown = { ...chest, x: chest.x + 3 };
  if (mode === "known")
    state.storageMemory = [
      {
        position: chest,
        dimension: c.dimension,
        at: Date.now(),
        stock: { shield: 1 },
        space: {},
      },
    ];
  Object.assign(w, {
    safeApproach: () => true,
    baseChests: () => (mode === "known" ? [chest, unknown] : [chest]),
    block: (p: Point) => {
      if (
        mode === "known" &&
        p.x === unknown.x &&
        p.y === unknown.y &&
        p.z === unknown.z
      )
        return "chest";
      if (p.x === chest.x && p.y === chest.y && p.z === chest.z) return "chest";
      if (p.y === work.y && p.z === 0) {
        if (p.x === 61) return "chest";
        if (p.x === 59) return "crafting_table";
      }
      if (mode === "flooded" && p.x === 83 && p.y === 16 && p.z === 2)
        return "water";
      if (p.y < 16 || p.z >= 3) return "stone";
      return "air";
    },
  });
  return fixture;
}

it.each([
  "previous trip",
  "old memory",
  "alarm",
  "new probes",
  "same visit",
  "roomy",
  "full chest",
  "partial stack",
  "reserved",
  "move_to",
  "open_window",
  "dig",
] as const)("checks relay cargo before inspection (%s)", async (mode) => {
  const { next, state, c, w, stores, provision, view, chest } = offAxis(mode);
  const site = state.relay;
  const e = state.experience;
  if (!site || !e?.depart) throw Error("missing relay trip");
  c.position.x = 83;
  const sameTrip = mode === "same visit" || mode === "new probes";
  const last = sameTrip ? e.depart : e.depart - 60000;
  e.probes = mode === "new probes" ? 2 : 1;
  if (mode === "alarm") e.alarm = "無収穫の調査が継続";
  site.lastVisit = last;
  site.detour = last;
  site.stay = { depart: last, probes: 1 };
  const block = w.block;
  w.block = (p) =>
    p.y === site.work.y - 1 &&
    p.x === site.work.x &&
    (p.z === site.entry.z || p.z === site.work.z)
      ? "stone"
      : block(p);
  if (mode === "open_window") state.locks = ["open_window"];
  const now = Date.now();
  if (mode === "reserved")
    state.jobs.push({
      id: 1,
      dimension: c.dimension,
      title: "supply",
      priority: 50,
      schedule: { when: "at", time: now + 60000 },
      intent: { kind: "supply", item: "cobblestone", count: 161 },
      deadline: null,
      goal: "",
      status: "queued",
      next: now + 60000,
      cursor: 0,
      tries: 0,
      phase: "",
      approved: [],
      cycles: 0,
      matched: 0,
      start: 0,
      urgent: false,
      triggered: false,
      skipped: [],
    });
  // Four stacks become three only if we can transfer at least 22 blocks.
  const capacity =
    mode === "full chest" ? 0 : mode === "partial stack" ? 21 : 23 * 64;
  const stored = {
    bread: 4,
    torch: 16,
    stick: 4,
    cobblestone: 24 * 64 - capacity,
  };
  site.cache = { at: now, stock: stored };
  state.storageMemory = [
    {
      position: site.chest,
      dimension: c.dimension,
      at: mode === "old memory" ? now - 19 * 60000 : now,
      stock: stored,
      space: { cobblestone: capacity },
    },
  ];
  Object.assign(c.stock, { cobblestone: 214, raw_iron: 40 });
  const inventory = Object.entries(c.stock)
    .flatMap(([name, count]) =>
      Array.from({ length: Math.ceil(count / 64) }, (_, i) => ({
        name,
        count: Math.min(64, count - 64 * i),
        durability: 90,
      })),
    )
    .map((item, i) => ({ ...item, slot: 9 + i }));
  const used = mode === "roomy" ? 33 : 36;
  Object.assign(c.stock, { saddle: used - inventory.length });
  while (inventory.length < used)
    inventory.push({
      name: "saddle",
      count: 1,
      durability: 0,
      slot: 9 + inventory.length,
    });
  Object.assign(view.self, { inventory });
  stores.refresh(state, w, c);
  const leg = next();
  if (!["previous trip", "old memory", "alarm", "new probes"].includes(mode)) {
    expect(leg ?? {}).not.toMatchObject({
      relay: site,
      relayEntry: site.entry,
    });
    return;
  }
  expect(stores.inspect(c)?.storage.position).toEqual(chest);
  expect(leg).toMatchObject({
    survey: site.work,
    relayEntry: site.entry,
    returning: false,
    op: { kind: "move_to" },
  });
  if (!leg) throw Error("missing relay return");
  await provision.run(
    leg,
    state,
    w,
    stores,
    async (op) => {
      if (op.kind !== "move_to") throw Error("expected relay walk");
      c.position = op.position;
      return view;
    },
    () => true,
  );
  if (mode === "old memory") {
    const check = next();
    expect(check).toMatchObject({
      op: { kind: "open_window" },
      storage: { position: site.chest },
    });
    expect(check?.deposit).toBeUndefined();
    const memory = state.storageMemory[0];
    if (!memory) throw Error("missing storage memory");
    memory.at = Date.now();
    site.lastVisit = e.depart;
  }
  expect(next()).toMatchObject({
    op: { kind: "open_window" },
    storage: { position: site.chest },
    deposit: { item: "cobblestone", count: 64 },
  });
  expect(c.stock.raw_iron).toBe(40);
});

it.each([
  "at face",
  "flooded",
  "near",
  "food",
  "dark",
  "hidden",
  "broken",
  "known food",
] as const)("checks reserve inspection priority (%s)", async (mode) => {
  const { next, c, state, view, stores, provision, w, chest } = offAxis(mode);
  const e = state.experience;
  if (!e?.passage) throw Error("missing gallery");
  e.galleries = [{ y: 16, alongX: false, line: 83, low: 0, high: 2 }];
  // Complete the kit so no equipment request can defer the chest check.
  Object.assign(c.stock, { iron_axe: 1, iron_hoe: 1 });
  Object.assign(view.self.equipment, {
    "off-hand": { name: "shield", durability: 100 },
    head: { name: "iron_helmet", durability: 100 },
    torso: { name: "iron_chestplate", durability: 100 },
    legs: { name: "iron_leggings", durability: 100 },
    feet: { name: "iron_boots", durability: 100 },
  });
  if (mode === "at face") c.position.x = e.passage.origin.x;
  if (mode === "known food") {
    c.food = 12;
    c.stock.bread = 0;
    state.storageMemory = [
      {
        position: chest,
        dimension: c.dimension,
        at: Date.now(),
        stock: { bread: 16 },
        space: {},
      },
    ];
  }
  const first = next();
  if (mode !== "at face" && mode !== "flooded") {
    expect(first).toMatchObject({
      storage: { position: chest },
      op: { kind: mode === "near" ? "open_window" : "move_to" },
      ...(mode === "known food" ? { take: { item: "bread" } } : {}),
    });
    return;
  }
  expect(stores.inspect(c)?.storage.position).toEqual(chest);
  let work = first;
  if (mode === "flooded") {
    expect(first).toMatchObject({
      resumeFace: true,
      op: { kind: "move_to" },
      survey: { x: 85, y: 16, z: 2 },
    });
    if (!first) throw Error("missing nearby workface");
    await provision.run(
      first,
      state,
      w,
      stores,
      async (op) => {
        if (op.kind !== "move_to") throw Error("expected a walk");
        c.position = op.position;
        return view;
      },
      () => true,
    );
    work = next();
  }
  expect(work?.op).toMatchObject({
    kind: "dig",
    position: { x: mode === "at face" ? 83 : 85, z: 3 },
  });
  expect(provision.decisions[0]?.checks).toContainEqual(
    expect.objectContaining({ area: "採鉄", detail: "備蓄まで残り 109 個" }),
  );
});

it.each(["dry", "flooded"])(
  "resumes local mining after landing off-axis with a %s tip before checking a distant chest",
  async (mode) => {
    const { next, provision, stores, c, w, state, view, chest } = offAxis(mode);
    const rejoin = next();
    expect(stores.inspect(c)?.storage.position).toEqual(chest);
    const tip = { x: mode === "dry" ? 83 : 85, y: 16, z: 2 };
    expect(rejoin).toMatchObject({
      survey: tip,
      op: { kind: "move_to" },
      resumeFace: true,
    });
    if (!rejoin) throw Error("missing rejoin");
    await provision.run(
      rejoin,
      state,
      w,
      stores,
      async (op) => {
        if (op.kind !== "move_to") throw Error("expected a walk");
        c.position = op.position;
        return view;
      },
      () => true,
    );
    expect(next()?.op).toMatchObject({
      kind: "dig",
      position: { x: tip.x, z: 3 },
    });
  },
);

it.each([
  "near",
  "food",
  "dark",
  "dig",
  "move_to",
  "known",
  "hidden",
  "broken",
])("keeps supply and permission checks off the gallery axis (%s)", (mode) => {
  const { next, chest, c, stores } = offAxis(mode);
  const action = next();
  if (mode === "known")
    expect(stores.inspect(c)?.storage.position).toEqual({
      ...chest,
      x: chest.x + 3,
    });
  if (mode === "move_to") {
    expect(action?.op?.kind).not.toBe("move_to");
    return;
  }
  expect(action).toMatchObject({
    storage: { position: chest },
    op: { kind: mode === "near" ? "open_window" : "move_to" },
    ...(mode === "known" ? { take: { item: "shield" } } : {}),
  });
});
