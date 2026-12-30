import { expect, it } from "vitest";
import { recordPassageWalk } from "../../src/control/gallery.js";
import { Prospect } from "../../src/control/prospect.js";
import {
  candidate,
  fitFurnace,
  stowCargo,
  reserve,
  miningShelter,
  furnaceBay,
  surfaceBase,
  canResupplyPick,
  relayDestination,
  residence,
  relayLanding,
  visitNeeded,
  unloadStone,
  inspectRelay,
  lightBehind,
  relayStep,
} from "../../src/control/relay.js";
import { prepare } from "../../src/control/expedition.js";
import { initial, passageKey } from "../../src/control/outcomes.js";
import { roomSchema } from "../../src/control/model.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { World, Context } from "../../src/control/planning.js";
function tunnel() {
  const dimension = "overworld",
    work = { x: 1, y: 32, z: 0 },
    origin = { ...work, x: 0 };
  const c = {
    dimension,
    health: 20,
    food: 20,
    tick: 1400,
    position: work,
    stock: { torch: 26 },
  } as unknown as Context;
  const s = roomSchema.parse({ landmarks: { home: { ...work, y: 64 } } });
  s.experience = initial(dimension, 1);
  s.experience.depart = 1;
  s.experience.passage = { origin, dx: 1, dz: 0, at: Date.now() };
  prepare(s, c, 1);
  if (!s.expedition) throw Error("missing order");
  s.expedition.frequent = true;
  const site = candidate(s, c);
  if (!site) throw Error("missing relay");
  const blocks = new Map<string, string>();
  const w = {
    context: () => c,
    visibleFloor: () => true,
    block: (p: Point) =>
      blocks.get(key(p)) ??
      (p.z === 0 && [32, 33].includes(p.y) ? "air" : "stone"),
    blockLight: () => 10,
    safeApproach: () => true,
    recipe: () => ({
      input: { stick: 2, cobblestone: 3 },
      count: 1,
      table: true,
      missing: 0,
    }),
  } as unknown as World;
  const inspect = (exit = true, unsafe = false) =>
    inspectRelay(
      s,
      w,
      c,
      site,
      () => exit,
      () => unsafe,
    );
  return { s, c, w, site, blocks, inspect };
}
it("allows uncertain exits and poor light but rejects protected or occupied work sites", () => {
  const { site, w, blocks, inspect } = tunnel();
  expect(inspect()).toBe(true);
  expect(inspect(false)).toBe(true);
  expect(inspect(true, true)).toBe(false);
  for (const [p, name] of [
    [site.work, "stone"],
    [site.chest, "chest"],
    [site.crafting_table, "lava"],
    [site.entry, "water"],
  ] as const) {
    blocks.set(key(p), name);
    expect(inspect()).toBe(false);
    blocks.clear();
  }
  w.blockLight = () => 1;
  expect(inspect()).toBe(true);
  w.blockLight = () => 10;
  w.safeApproach = () => false;
  expect(inspect()).toBe(true);
});
it("uses the visited bench past a raised entry only from inside and rechecks both fixtures and protection", () => {
  const { s, c, w, site, blocks, inspect } = tunnel();
  site.placed.push("chest", "crafting_table");
  blocks.set(key(site.entry), "cobblestone");
  blocks.set(key(site.chest), "chest");
  blocks.set(key({ ...site.chest, y: 33 }), "air");
  blocks.set(key(site.crafting_table), "crafting_table");
  const local = (deny?: Point) =>
    inspectRelay(
      s,
      w,
      c,
      site,
      () => true,
      (p) => !!deny && key(deny) === key(p),
      undefined,
      "approach",
    );
  expect(local()).toBe(false);
  site.visits = 1;
  expect(local()).toBe(true);
  expect(inspect()).toBe(false);
  for (const p of [site.entry, site.work, site.chest, site.crafting_table])
    expect(local(p)).toBe(false);
  c.position = { ...site.entry, x: -1 };
  expect(local()).toBe(false);
  c.position = site.work;
  for (const p of [site.chest, site.crafting_table]) {
    const k = key(p);
    const name = blocks.get(k);
    if (!name) throw Error("missing fixture");
    blocks.set(k, "air");
    expect(local()).toBe(false);
    blocks.set(k, name);
  }
  blocks.set(key(site.entry), "lava");
  expect(local()).toBe(false);
});

it("excavates visible side niches, retains path, checks equipment and replenishes from a fresh inventory", () => {
  const { site, w, s, c, blocks, inspect } = tunnel();
  const free = {
    chest: 1,
    crafting_table: 1,
    stone_pickaxe: 2,
    bread: 10,
    torch: 28,
    stick: 4,
    cobblestone: 6,
  };
  const next = () => relayStep(w, c, site, free, "stone_pickaxe", undefined);
  for (const name of ["crafting_table", "chest"] as const) {
    for (const dy of [1, 0]) {
      const p = { ...site[name], y: site.work.y + dy };
      expect(inspect()).toBe(true);
      expect(next()?.op).toMatchObject({ kind: "dig", position: p });
      blocks.set(key(p), "air");
    }
    expect(next()?.op).toMatchObject({
      kind: "place",
      position: site[name],
      item: name,
    });
    blocks.set(key(site[name]), name);
    site.placed.push(name);
  }
  s.relay = site;
  expect(inspect()).toBe(true);
  expect(next()?.op?.kind).toBe("open_window");
  expect(relayStep(w, c, site, free, undefined, {})?.deposit).toEqual({
    item: "bread",
    count: 2,
  });
  expect(
    relayStep(w, c, site, { ...free, bread: 6 }, undefined, { bread: 3 }),
  ).toMatchObject({ take: { item: "bread", count: 2 } });
  expect(
    relayStep(w, c, site, { ...free, stone_pickaxe: 1 }, undefined, {})?.op,
  ).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  expect(roomSchema.parse(s).relay?.placed).toEqual([
    "crafting_table",
    "chest",
  ]);
  blocks.set(key(site.chest), "air");
  expect(inspect()).toBe(false);
});

it("separates corridor light from safe working light and checks for a real torch", () => {
  const { s, c, w, blocks } = tunnel();
  c.position = { ...c.position, x: 3 };
  const r = candidate(s, c);
  if (!r) throw Error("no site");
  const reasons: string[] = [];
  w.blockLight = () => 5;
  const valid = () =>
    inspectRelay(
      s,
      w,
      c,
      r,
      () => true,
      () => false,
      (x) => reasons.push(x),
    );
  expect(valid()).toBe(true);
  expect(reasons).toEqual(["作業床の光量不足"]);
  const pos = { ...r.work, x: 2 };
  expect(lightBehind(w, r, { torch: 8 })).toBeUndefined();
  expect(lightBehind(w, r, { torch: 9 })?.op).toMatchObject({
    kind: "place",
    position: pos,
  });
  blocks.set(key(pos), "torch");
  expect(valid()).toBe(true);
  blocks.set(key(pos), "water");
  expect(valid()).toBe(false);
});

it("checks the real side passage and visit identity before diverting from a landing", () => {
  const { s, c, w, site, blocks } = tunnel();
  for (const name of ["chest", "crafting_table"] as const) {
    site.placed.push(name);
    blocks.set(key({ ...site[name], y: site[name].y + 1 }), "air");
    blocks.set(key(site[name]), name);
  }
  s.relay = site;
  c.position = site.entry;
  const free = {
    bread: 9,
    torch: 28,
    stone_pickaxe: 2,
    stick: 4,
    cobblestone: 6,
  };
  const visit = () => visitNeeded(s, w, c, free, 2);
  const safe = () =>
    inspectRelay(
      s,
      w,
      c,
      site,
      () => true,
      () => false,
      undefined,
      true,
    );
  expect(visit()).toBe(site);
  expect(safe()).toBe(true);
  expect(candidate(s, c)).toBeUndefined();
  blocks.set(key(site.work), "water");
  expect(safe()).toBe(false);
  expect(visit()).toBeUndefined();
  blocks.delete(key(site.work));
  blocks.delete(key(site.chest));
  expect(safe()).toBe(false);
  expect(visit()).toBeUndefined();
  blocks.set(key(site.chest), "chest");
  expect(visit()).toBe(site);
  site.cache = {
    at: Date.now(),
    stock: { bread: 4, torch: 16, stick: 4, cobblestone: 6 },
  };
  expect(visit()).toBeUndefined();
  free.bread = 5;
  expect(visit()).toBe(site);
  site.detour = 1;
  expect(visit()).toBeUndefined();
  if (s.experience) s.experience.depart = 2;
  expect(visit()).toBe(site);
  c.tick = 17000;
  c.rain = true;
  expect(visit()).toBe(site);
});
it("prioritises missing supplies over deliveries and replaces worn picks with bounded spares", () => {
  const { c, w, site } = tunnel();
  site.placed.push("chest", "crafting_table");
  const free = {
    bread: 12,
    torch: 21,
    stone_pickaxe: 2,
    stick: 4,
    cobblestone: 6,
  };
  const stored = { torch: 4 };
  expect(relayStep(w, c, site, free, undefined, stored, 2)).toMatchObject({
    take: { item: "torch", count: 3 },
  });
  expect(relayStep(w, c, site, free, undefined, stored, 1)?.op).toMatchObject({
    kind: "craft",
    item: "stone_pickaxe",
  });
  expect(
    relayStep(w, c, site, { ...free, stone_pickaxe: 3 }, undefined, stored, 1)
      ?.op?.kind,
  ).toBe("open_window");
  expect(relayStep(w, c, site, free, undefined, undefined, 1)?.op?.kind).toBe(
    "open_window",
  );
});

it("splits only a verified downward path and retains a risky relay approach", () => {
  const { s, c, w, site, blocks } = tunnel();
  s.relay = site;
  blocks.set(key(site.chest), "chest");
  blocks.set(key(site.crafting_table), "crafting_table");
  site.placed.push("chest", "crafting_table");
  const free = { bread: 12, torch: 32 };
  c.position = { x: 0, y: 64, z: 0 };
  expect(visitNeeded(s, w, c, free, 1)).toBeUndefined();
  expect(visitNeeded(s, w, c, free, 1, true)).toBe(site);
  const home = c.position;
  const p = (x: number) => ({ x, y: 64 - x, z: 0 });
  w.block = (q) =>
    q.z !== 0 || q.x < 0 || q.x > 24 || q.y < p(q.x).y
      ? "stone"
      : q.x === 24 && q.y === 40
        ? "torch"
        : "air";
  const run = (stop: Point) =>
    new Prospect().plan(
      w,
      c,
      home,
      () => false,
      Array.from({ length: 12 }, (_, i) => p(-i - 1)),
      undefined,
      true,
      s.experience,
      stop,
    );
  expect(run(p(16))?.survey).toEqual(p(16));
  expect(run({ ...p(16), z: 2 })?.survey).toEqual(p(24));
  w.safeApproach = (q) => q.x !== 16;
  expect(run(p(16))?.survey).toEqual(p(16));
});
it("keeps an unloaded workshop and reconsiders its floor after a hazard clears", () => {
  const { s, c, w, site, blocks } = tunnel();
  s.relay = site;
  for (const k of ["chest", "crafting_table"] as const) {
    blocks.set(key(site[k]), k);
    site.placed.push(k);
  }
  expect(residence(s, { ...w, block: () => null }, c)).toBe(site);
  site.entry = { ...site.entry, x: site.entry.x - 1 };
  for (const [p, name] of [
    [site.entry, "water"],
    [{ ...site.entry, x: site.entry.x + 1 }, "lava"],
    [{ ...site.work, y: site.work.y + 1 }, "lava"],
    [{ ...site.work, y: site.work.y - 1 }, "magma_block"],
  ] as const) {
    blocks.set(key(p), name);
    expect(residence(s, w, c)).toBeUndefined();
    blocks.delete(key(p));
    expect(residence(s, w, c)).toBe(site);
  }
});

it("uses an intact relay between headings without marking a surface return", () => {
  const { s, c, w, site, blocks } = tunnel();
  const e = s.experience;
  const home = s.landmarks?.home;
  if (!e || !home) throw Error("missing trip");
  e.descended = true;
  e.alarm = "無収穫の調査が継続";
  for (const name of ["chest", "crafting_table"] as const) {
    site.placed.push(name);
    blocks.set(key({ ...site[name], y: site[name].y + 1 }), "air");
    blocks.set(key(site[name]), name);
  }
  s.relay = site;
  c.position = { ...site.entry, x: -4 };
  const allowed = () => !!relayDestination(s, w, c, site, () => false);
  expect(allowed()).toBe(true);
  expect(
    !!relayDestination(s, w, c, site, (p) => key(p) === key(site.work)),
  ).toBe(false);
  site.stay = { depart: 1, probes: 0 };
  expect(allowed()).toBe(false);
  e.probes++;
  expect(allowed()).toBe(true);
  c.stock.raw_iron = 23;
  expect(allowed()).toBe(true);
  c.stock.raw_iron = 24;
  expect(allowed()).toBe(false);
  delete c.stock.raw_iron;
  blocks.delete(key(site.chest));
  expect(allowed()).toBe(false);
  blocks.set(key(site.chest), "chest");
  const trip = new Prospect();
  trip.plan(w, c, home, () => false, [], undefined, true, e);
  trip.recordResult(
    { survey: site.entry, returning: true, via: true, phase: "return" },
    true,
  );
  expect(trip.returningToBase).toBe(true);
  trip.recordResult(
    {
      survey: site.work,
      returning: false,
      gallery: true,
      relayEntry: site.entry,
      phase: "relay",
    },
    true,
  );
  c.position = site.work;
  expect(trip.returningToBase).toBe(false);
  expect(allowed()).toBe(false);
  const front = { ...site.work, x: site.work.x + 1 };
  // Older probe entries need not survive past a visit to another heading.
  expect(e.sites).toHaveLength(0);
  w.visibleFloor = (p) => p.z === site.work.z;
  expect(trip.branchStep(w, c, () => false, e)).toMatchObject({
    kind: "walk",
    p: front,
  });
  expect(
    trip.branchStep(w, c, (q) => key(q) === key(front), e),
  ).toBeUndefined();
  blocks.set(key({ ...front, y: front.y + 1 }), "stone");
  expect(trip.branchStep(w, c, () => false, e)?.kind).toBe("dig");
  expect(roomSchema.parse(s).landmarks?.home).toEqual(home);
});

it("uses a surviving landing and opens a blocked chest before relying on reserves", () => {
  const { s, c, w, site, blocks } = tunnel();
  const e = s.experience;
  if (!e) throw Error("missing trip");
  e.descended = true;
  e.alarm = "無収穫の調査が継続";
  s.relay = site;
  const above = (p: Point, dy = 1) => ({ ...p, y: p.y + dy });
  for (const name of ["chest", "crafting_table"] as const) {
    site.placed.push(name);
    blocks.set(key(site[name]), name);
    blocks.set(key(above(site[name])), "cobblestone");
    blocks.set(key(above(site[name], -1)), "air");
  }
  blocks.set(key(above(site.work, -1)), "air");
  blocks.set(key(above(site.work)), "cobblestone");
  c.position = { ...site.entry, x: -4 };
  const stand = () => relayLanding(s, w, c, site, () => false);
  expect(stand()).toEqual(site.entry);
  expect(
    relayLanding(s, w, c, site, (p) => key(p) === key(above(site.chest))),
  ).toBeUndefined();
  c.position = site.entry;
  const next = () =>
    relayStep(w, c, site, { stone_pickaxe: 1 }, "stone_pickaxe", undefined);
  w.visibleFloor = () => false;
  expect(next()).toBeUndefined();
  w.visibleFloor = () => true;
  expect(next()?.op).toEqual({ kind: "dig", position: above(site.chest) });
  blocks.set(key(above(site.chest)), "air");
  expect(next()?.op?.kind).toBe("open_window");
  blocks.set(key(above(site.entry, -1)), "air");
  expect(stand()).toBeUndefined();
  blocks.set(key(above(site.entry, -1)), "stone");
  blocks.set(key(site.chest), "air");
  expect(stand()).toBeUndefined();
});

it("plans a replacement with no pick and verifies the actual sticks before crafting", () => {
  const { w, c, site } = tunnel();
  site.placed.push("chest", "crafting_table");
  site.cache = { at: 1, stock: { stick: 4 } };
  const free = { torch: 24, cobblestone: 6 };
  expect(canResupplyPick(w, site, free)).toBe(true);
  expect(canResupplyPick(w, site, { torch: 24, cobblestone: 2 })).toBe(false);
  const task = (stock?: Record<string, number>) =>
    relayStep(w, c, site, free, undefined, stock);
  expect(task()?.op?.kind).toBe("open_window");
  expect(task({})?.op?.kind).not.toBe("craft");
  expect(task({ stick: 4 })).toMatchObject({
    take: { item: "stick", count: 2 },
  });
  const after = { ...free, stick: 2 };
  const stop = (stone_pickaxe: number, torch: number) =>
    relayStep(w, c, site, { ...after, torch, stone_pickaxe }, undefined, {})
      ?.op;
  expect(stop(1, 9)).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  expect(stop(2, 9) ?? {}).not.toMatchObject({ item: "stone_pickaxe" });
  expect(stop(1, 7) ?? {}).not.toMatchObject({ item: "stone_pickaxe" });
  expect(
    relayStep(
      w,
      c,
      site,
      { ...after, torch: 16, wooden_pickaxe: 1 },
      undefined,
      {},
    )?.op,
  ).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  expect(relayStep(w, c, site, after, undefined, {})?.op).toMatchObject({
    kind: "craft",
    item: "stone_pickaxe",
    count: 1,
  });
  expect(
    relayStep(w, c, site, { ...after, iron_pickaxe: 1 }, undefined, {})?.op
      ?.kind,
  ).toBe("craft");
  expect(
    relayStep(
      w,
      c,
      site,
      { ...after, iron_pickaxe: 1, stone_pickaxe: 1 },
      undefined,
      {},
    )?.op?.kind,
  ).not.toBe("craft");
});

it("uses actual relay capacity for excess stone before replacing a pick", () => {
  const { s, c, w, site, blocks } = tunnel();
  blocks.set(key(site.chest), "chest");
  blocks.set(key(site.crafting_table), "crafting_table");
  site.placed.push("chest", "crafting_table");
  s.relay = site;
  const stock = { bread: 4, torch: 16, coal: 4, cobblestone: 6 };
  site.cache = { at: Date.now(), stock };
  const free = {
    coal: 4,
    bread: 12,
    torch: 40,
    stone_pickaxe: 2,
    cobblestone: 513,
  };
  c.stock = free;
  for (const count of [33, 55, 64]) {
    const one = { ...free, cobblestone: count };
    expect(
      visitNeeded(s, w, { ...c, stock: one }, one, 2, true, true),
    ).toBeUndefined();
  }
  expect(unloadStone({ cobblestone: 65 }, { cobblestone: 33 }, 1)).toBe(1);
  expect(unloadStone({ cobblestone: 66 }, { cobblestone: 33 }, 1)).toBe(0);
  expect(unloadStone({ cobblestone: 128 }, { cobblestone: 128 }, 63)).toBe(0);
  expect(unloadStone({ cobblestone: 128 }, { cobblestone: 128 }, 64)).toBe(64);
  expect(visitNeeded(s, w, c, free, 2, true)).toBeUndefined();
  expect(visitNeeded(s, w, c, free, 2, true, true)).toBe(site);
  const next = (space: number, count = 513) =>
    relayStep(
      w,
      { ...c, stock: { ...free, cobblestone: count } },
      site,
      { ...free, cobblestone: count },
      undefined,
      stock,
      2,
      { cobblestone: space },
    )?.deposit;
  expect(next(90)).toEqual({ item: "cobblestone", count: 64 });
  expect(next(3)?.count).toBe(3);
  expect(next(64, 33)).toBeUndefined();
  expect(next(64, 32)).toBeUndefined();
  expect(next(0)).toBeUndefined();
  site.detour = s.experience?.depart;
  expect(visitNeeded(s, w, c, free, 2, true, true)).toBeUndefined();
});

it("skips a full relay, tops up compatible stacks and still allows withdrawals", () => {
  const { site, w, s, c, blocks } = tunnel();
  blocks.set(key(site.chest), "chest");
  blocks.set(key(site.crafting_table), "crafting_table");
  site.placed.push("chest", "crafting_table");
  s.relay = site;
  const free = { stone_pickaxe: 2, bread: 10, torch: 28, cobblestone: 129 };
  const full = { bread: 0, torch: 0, cobblestone: 0 };
  const next = (bread: number, torch: number, room = full) =>
    relayStep(w, c, site, { ...free, bread }, undefined, { torch }, 2, room);
  expect(next(10, 0)).toBeUndefined();
  expect(next(10, 14, { ...full, torch: 50 })?.deposit).toEqual({
    item: "torch",
    count: 2,
  });
  expect(
    relayStep(
      w,
      c,
      site,
      { ...free, bread: 6 },
      undefined,
      { bread: 3 },
      2,
      full,
    ),
  ).toMatchObject({ take: { item: "bread", count: 2 } });
  site.cache = { at: Date.now(), stock: {} };
  const ctx = { ...c, stock: free };
  expect(visitNeeded(s, w, ctx, free, 2, true, true, full)).toBeUndefined();
  expect(
    visitNeeded(s, w, ctx, free, 2, true, true, { ...full, cobblestone: 64 }),
  ).toBe(site);
});

it("does not relight a workshop when a side passage already lights the floor", () => {
  const { s, c, w, blocks } = tunnel();
  c.position = { ...c.position, x: 3 };
  const r = candidate(s, c);
  if (!r) throw Error("no site");
  w.blockLight = () => 0;
  const lamp = () => lightBehind(w, r, { torch: 12 });
  const side = (z: number) => key({ ...r.work, z });
  for (let z = 1; z < 6; z++) blocks.set(side(z), "air");
  blocks.set(side(6), "torch");
  expect(lamp()).toBeUndefined();
  const reasons: string[] = [];
  inspectRelay(
    s,
    w,
    c,
    r,
    () => true,
    () => false,
    (x) => reasons.push(x),
  );
  expect(reasons).not.toContain("作業床の光量不足");
  blocks.set(side(3), "stone");
  expect(lamp()?.op?.kind).toBe("place");
  blocks.set(side(3), "air");
  blocks.set(side(6), "air");
  blocks.set(side(7), "torch");
  expect(lamp()?.op?.kind).toBe("place");
});

it.each([
  "craft",
  "carried",
  "installed",
  "empty bay",
  "screened bay",
  "protected",
  "masonry",
  "no pick",
  "short materials",
  "hidden",
  "two high",
] as const)("opens a single rock kiln bay at a relay (%s)", (mode) => {
  const { c, w, site, blocks } = tunnel();
  for (const k of ["chest", "crafting_table"] as const) {
    site.placed.push(k);
    blocks.set(key(site[k]), k);
    blocks.set(key({ ...site[k], y: site.work.y + 1 }), "air");
  }
  // All four diagonal bays start as solid stone in tunnel(). Only one
  // has headroom, a visible lower block and a solid natural floor.
  const bay = { ...site.chest, x: site.work.x + 1 };
  const above = { ...bay, y: bay.y + 1 };
  const other = { ...site.crafting_table, x: site.work.x - 1 };
  if (mode !== "two high") blocks.set(key(above), "air");
  if (mode === "masonry") blocks.set(key(bay), "stone_bricks");
  if (mode === "installed" || mode === "empty bay" || mode === "screened bay") {
    blocks.set(key(other), mode === "installed" ? "furnace" : "air");
    blocks.set(key({ ...other, y: other.y + 1 }), "air");
  }
  w.visibleFloor = (p, surface) =>
    surface
      ? mode !== "screened bay" &&
        (key(p) === key(bay) || key(p) === key(other)) &&
        w.block(p) === "air"
      : mode !== "hidden" && key(p) === key(above);
  w.recipe = (name, stock) =>
    name === "furnace"
      ? {
          input: { cobblestone: 8 },
          count: 1,
          table: true,
          missing: Math.max(0, 8 - (stock.cobblestone ?? 0)),
        }
      : undefined;
  const carried = [
    "carried",
    "installed",
    "empty bay",
    "screened bay",
  ].includes(mode);
  c.stock = {
    spruce_log: 2,
    spruce_planks: 3,
    stick: 1,
    stone_pickaxe: mode === "no pick" ? 0 : 1,
    cobblestone: carried ? 0 : mode === "short materials" ? 7 : 8,
    furnace: carried ? 1 : 0,
  };
  const plan = () =>
    fitFurnace(
      w,
      c,
      site,
      c.stock,
      (p) => mode === "protected" && key(p) === key(bay),
    );
  const first = plan();
  if (mode === "empty bay") {
    expect(first?.op).toMatchObject({
      kind: "place",
      item: "furnace",
      position: other,
    });
    return;
  }
  if (mode !== "craft" && mode !== "carried") {
    expect(first).toBeUndefined();
    return;
  }
  if (!carried) {
    expect(plan()?.op).toMatchObject({
      kind: "craft",
      item: "furnace",
      count: 1,
    });
    c.stock.cobblestone = 0;
    c.stock.furnace = 1;
  }
  expect(plan()).toMatchObject({
    op: { kind: "dig", position: bay },
    expectedBlock: "stone",
  });
  blocks.set(key(bay), "air");
  expect(plan()?.op).toMatchObject({
    kind: "place",
    item: "furnace",
    position: bay,
  });
  blocks.set(key(bay), "furnace");
  expect(plan()).toBeUndefined();
});

it("keeps the surface landmark separate and builds a furnace beside a live workshop", () => {
  const { s, c, w, site, blocks } = tunnel();
  s.relay = site;
  s.landmarks = { home: site.chest, bed: { ...site.entry, y: 68 } };
  const surface = surfaceBase(s);
  if (!surface) throw Error();
  expect(surface).toEqual(s.landmarks.bed);
  s.landmarks = { home: site.chest, bed: site.entry, respawn: surface };
  expect(surfaceBase(s)).toEqual(surface);
  const bay = { ...site.chest, x: site.chest.x + 1 };
  for (const k of ["chest", "crafting_table"] as const) {
    site.placed.push(k);
    blocks.set(key(site[k]), k);
    blocks.set(key({ ...site[k], y: 33 }), "air");
  }
  blocks.set(key(bay), "air");
  site.cache = { at: Date.now(), stock: { cobblestone: 12 } };
  const test = (free: Record<string, number>) =>
    fitFurnace(
      {
        ...w,
        recipe: () => ({
          input: { cobblestone: 8 },
          count: 1,
          table: true,
          missing: free.cobblestone ? 0 : 8,
        }),
      },
      c,
      site,
      free,
      () => false,
    );
  expect(test({})).toMatchObject({ take: { item: "cobblestone", count: 8 } });
  expect(test({ cobblestone: 8 })?.op).toMatchObject({
    kind: "craft",
    item: "furnace",
  });
  expect(test({ furnace: 1 })?.op).toMatchObject({
    kind: "place",
    position: bay,
  });
  expect(furnaceBay(w, site, (p) => key(p) === key(bay))).toBeUndefined();
  blocks.set(key(bay), "furnace");
  expect(test({ furnace: 1 })).toBeUndefined();
  site.furnace = bay;
  const e = s.experience;
  if (!e) throw Error();
  e.descended = true;
  c.stock.raw_iron = 2;
  expect(miningShelter(s, c)).toBe(site);
  const prior = s.landmarks;
  s.landmarks = { home: site.chest, bed: site.entry, respawn: site.entry };
  site.visits = 1;
  expect(
    relayLanding(s, w, { ...c, position: site.work }, site, () => false),
  ).toEqual(site.work);
  s.landmarks = prior;
  const trip = new Prospect();
  trip.recordResult(
    {
      phase: "arrival",
      survey: site.work,
      gallery: true,
      relayEntry: site.entry,
      returning: false,
    },
    true,
  );
  trip.resumeWorkshop(c, surface, site.entry);
  expect(trip.branchStep(w, c, () => false, e)).toMatchObject({ kind: "walk" });
  const dx = Math.sign(site.work.x - site.entry.x),
    dz = Math.sign(site.work.z - site.entry.z);
  e.dryPassages = [
    {
      key: passageKey({ origin: site.work, dx, dz }),
      retry: Date.now() + 900000,
    },
  ];
  expect(trip.branchStep(w, c, () => false, e)).toMatchObject({
    kind: "walk",
    branch: { dx, dz },
  });
  expect(trip.branchStep(w, c, () => true, e)).toBeUndefined();
  const forward = { origin: site.work, dx, dz };
  const position = { ...site.work, x: site.work.x + dx, z: site.work.z + dz };
  const next = { ...c, position };
  expect(recordPassageWalk(e, forward, c, next, position)).toBe(true);
  trip.rememberBranch(forward, true);
  for (const y of [32, 33]) {
    blocks.set(key({ ...position, x: position.x + 1, y }), "chest");
    blocks.set(key({ ...position, z: 1, y }), "air");
    blocks.set(key({ ...position, z: -1, y }), "chest");
  }
  expect(trip.branchStep(w, next, () => false, e)).toMatchObject({
    kind: "walk",
    p: { ...position, z: 1 },
  });
  expect(trip.branchStep(w, next, (p) => p.z === 1, e)).toBeUndefined();
  const foot = { ...position, x: position.x + 1 },
    head = { ...foot, y: 33 },
    floor = { ...foot, y: 31 };
  blocks.set(key(head), "cobblestone");
  blocks.set(key(foot), "air");
  blocks.set(key(floor), "torch");
  const nextStep = () =>
    trip.branchStep(
      { ...w, visibleFloor: (p) => w.block({ ...p, y: p.y - 1 }) !== "torch" },
      next,
      () => false,
      e,
      undefined,
      true,
      true,
    );
  expect(nextStep()).toMatchObject({
    kind: "dig",
    p: head,
    rock: "cobblestone",
  });
  blocks.set(key(head), "air");
  expect(nextStep()).toMatchObject({ kind: "dig", p: floor, rock: "torch" });
  blocks.set(key(floor), "air");
  expect(nextStep()).toMatchObject({ kind: "bridge", p: foot });
  blocks.set(key(floor), "cobblestone");
  expect(nextStep()).toMatchObject({ kind: "walk", p: foot });
});

it("stores spare cargo in bounded stacks while retaining ore, food, tools and fuel", () => {
  const { site } = tunnel();
  const keep = { coal: 4, raw_iron: 3, iron_pickaxe: 1, bread: 12, oak_log: 8 };
  expect(stowCargo(site, keep)).toBeUndefined();
  expect(stowCargo(site, { raw_copper: 23 })).toBeUndefined();
  expect(stowCargo(site, { raw_copper: 24 })?.deposit?.count).toBe(24);
  expect(stowCargo(site, { ...keep, raw_copper: 85 })).toMatchObject({
    deposit: { item: "raw_copper", count: 64 },
    storage: { position: site.chest },
  });
  expect(reserve("raw_copper", { raw_copper: 85 })).toBe(0);
  expect(reserve("raw_iron", keep)).toBe(3);
});

it("opens a spaced side face on a dry workshop approach before its dead end", () => {
  const { s, c, w, site, blocks } = tunnel();
  const e = s.experience;
  if (!e) throw Error();
  e.descended = true;
  const trip = new Prospect();
  trip.resumeWorkshop(c, { ...site.work, y: 68 }, site.entry);
  const forward = { origin: site.work, dx: 1, dz: 0 };
  let next = c;
  for (let x = 1; x <= 3; x++) {
    const before = next;
    next = { ...c, position: { ...site.work, x: site.work.x + x } };
    expect(recordPassageWalk(e, forward, before, next, next.position)).toBe(
      true,
    );
  }
  const position = next.position;
  trip.rememberBranch(forward, true);
  const plan = (protect = false) =>
    trip.branchStep(w, next, (p) => protect && p.z !== 0, e);
  expect(plan()?.kind).toBe("walk");
  e.dryPassages = [{ key: passageKey(forward), retry: Date.now() + 900000 }];
  expect(plan(true)?.kind).toBe("walk");
  e.galleries = [
    { alongX: false, line: position.x + 1, low: -4, high: 4, y: position.y },
  ];
  expect(plan()?.kind).toBe("walk");
  e.galleries = [
    { alongX: false, line: position.x + 3, low: -4, high: 4, y: position.y },
  ];
  expect(plan()).toMatchObject({
    kind: "dig",
    p: { ...position, z: 1, y: 33 },
  });
  for (const z of [-1, 1]) {
    for (const y of [32, 33]) blocks.set(key({ ...position, y, z }), "air");
  }
  expect(plan()).toMatchObject({ kind: "walk", p: { ...position, z: 1 } });
  expect(plan(true)).toMatchObject({
    kind: "walk",
    p: { ...position, x: position.x + 1 },
  });
  for (const z of [-2, 2]) {
    for (const y of [32, 33]) blocks.set(key({ ...position, y, z }), "air");
  }
  expect(plan()).toMatchObject({
    kind: "walk",
    p: { ...position, x: position.x + 1 },
  });
  e.dryPassages = [];
  expect(plan()?.kind).toBe("walk");
});

it("skips known full and partial stacks without using reserved items", () => {
  const { site } = tunnel();
  const free = { andesite: 8, gravel: 1, granite: 3 };
  const space = { andesite: 7, gravel: 0, granite: 3 };
  expect(stowCargo(site, free, free, space)?.deposit).toEqual({
    item: "granite",
    count: 3,
  });
  expect(stowCargo(site, free, { ...free, granite: 4 }, space)).toBeUndefined();
});

it("turns carried logs into replacement handles before leaving the workshop", () => {
  const { w, c, site } = tunnel();
  site.placed.push("chest", "crafting_table");
  const world: World = {
    ...w,
    recipe: (item, stock) => {
      const input: Record<string, number> =
        item === "stick"
          ? { birch_planks: 2 }
          : item === "birch_planks"
            ? { birch_log: 1 }
            : { stick: 2, cobblestone: 3 };
      return {
        input,
        count: item === "stone_pickaxe" ? 1 : 4,
        table: item === "stone_pickaxe",
        missing: Object.entries(input).reduce(
          (n, [k, v]) => n + Math.max(0, v - (stock[k] ?? 0)),
          0,
        ),
      };
    },
  };
  const free = { torch: 28, cobblestone: 64, stone_pickaxe: 1 };
  const next = (stock: Record<string, number>) =>
    relayStep(world, c, site, { ...free, ...stock }, undefined, {})?.op;
  expect(canResupplyPick(world, site, { ...free, birch_log: 1 })).toBe(true);
  expect(canResupplyPick(world, site, free)).toBe(false);
  expect(next({ torch: 9, stick: 1, birch_planks: 4 })).toMatchObject({
    kind: "craft",
    item: "stick",
  });
  expect(next({ birch_log: 1 })).toMatchObject({
    kind: "craft",
    item: "birch_planks",
  });
  expect(next({ birch_planks: 4 })).toMatchObject({
    kind: "craft",
    item: "stick",
  });
  expect(next({ stick: 4 })).toMatchObject({
    kind: "craft",
    item: "stone_pickaxe",
  });
});

it("tops up a departing kit with spare ingredients only at the workshop", () => {
  const { c, w, site } = tunnel();
  site.placed.push("chest", "crafting_table");
  w.recipe = (item) => {
    if (item === "torch")
      return {
        input: { stick: 1, coal: 1 },
        count: 4,
        table: false,
        missing: 0,
      };
    if (item === "bread")
      return { input: { wheat: 3 }, count: 1, table: true, missing: 0 };
    return undefined;
  };
  const free = {
    stone_pickaxe: 2,
    torch: 21,
    stick: 1,
    coal: 2,
    wheat: 3,
    bread: 7,
  };
  const next = (
    values: Record<string, number>,
    stock: Record<string, number> = {},
  ) => relayStep(w, c, site, values, undefined, stock, 2);
  expect(next(free)?.op).toMatchObject({
    kind: "craft",
    item: "torch",
    count: 4,
  });
  expect(next({ ...free, torch: 25 })?.op).toMatchObject({
    kind: "craft",
    item: "bread",
    count: 1,
  });
  expect(next({ ...free, torch: 25, cooked_beef: 1 })?.op?.kind).not.toBe(
    "craft",
  );
  expect(next({ ...free, wheat: 2, coal: 1, raw_iron: 32 })?.op?.kind).not.toBe(
    "craft",
  );
  expect(next({ ...free, wheat: 2, stick: 0 })?.op?.kind).not.toBe("craft");
  expect(next({ ...free, wheat: 0 }, { torch: 3 })).toMatchObject({
    take: { item: "torch", count: 3 },
  });
  c.position = site.entry;
  expect(next(free)?.op?.kind).not.toBe("craft");
});
