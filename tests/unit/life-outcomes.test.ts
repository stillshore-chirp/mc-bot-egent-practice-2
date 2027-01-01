import Database from "better-sqlite3";
import { Archive } from "../../src/control/archive.js";
import { recordWork, workRetry } from "../../src/control/provision-policy.js";
import { DecisionChecks } from "../../src/control/decision.js";
import { fieldExit } from "../../src/control/garden.js";
import { roomSchema as fieldRoom } from "../../src/control/model.js";
import {
  Prospect,
  climbBack,
  ironLandings,
  nearbyGallery,
  nearbyWorkface,
  closerLeg,
  rememberedEntry,
} from "../../src/control/prospect.js";
import { it, expect, vi } from "vitest";
import {
  observe,
  experience,
  address,
  passageKey,
  initial,
  assess,
  record,
  recordPassiveIron,
  detect,
  rememberBank,
  beyondBank,
} from "../../src/control/outcomes.js";
import {
  crosscut,
  reconcilePassageStep,
  recordPassageCut,
  lateralSample,
  nearbyTip,
  recordPassageWalk,
  refillTarget,
  retrace,
  segment,
} from "../../src/control/gallery.js";
import type { Context, World } from "../../src/control/planning.js";
import { CompanionStore } from "../../src/player/store.js";
import { Provisioner } from "../../src/control/provision.js";
import { Stores } from "../../src/control/storage.js";
import { view as fieldView } from "./control-room-fixture.js";

const b = {
  health: 20,
  food: 19,
  ingots: 4,
  raw: 0,
  diamond: 0,
  armor: 0,
  worn: 0,
  torches: 8,
  bread: 3,
  tool: 32,
};
it("separates work products, maintenance, inventory transfers, losses and missing evidence", () => {
  expect(assess(b, { ...b, raw: 1 }, "move_to", true, false)).toBe(
    "目標差分なし",
  );
  expect(assess(b, { ...b, raw: 1 }, "collect_item", false, false)).toBe(
    "回収失敗",
  );
  expect(assess(b, { ...b, raw: 1 }, "collect_item", true, false)).toBe(
    "鉄を取得",
  );
  expect(assess(b, undefined, "equip", true, false)).toBe("未確認");
  expect(assess(b, { ...b, worn: 1 }, "equip", true, false)).toBe(
    "鉄防具を装着",
  );
  expect(assess(b, { ...b, armor: 1, ingots: 0 }, "craft", true, false)).toBe(
    "鉄防具を製作",
  );
  expect(assess(b, { ...b, health: 0 }, "move_to", true, false)).toContain(
    "死亡",
  );
  expect(assess(b, { ...b, food: 20 }, "consume", true, false)).toBe(
    "生活維持",
  );
});
it("retains real failures past 18 stops and reopens a stalled goal on real yield", () => {
  const e = initial("overworld", 1);
  for (let i = 0; i < 25; i++)
    record(
      e,
      String(i),
      "surface/" + String(i),
      "move_to",
      b,
      b,
      i !== 0,
      i,
      i + 1,
    );
  const saved = experience.parse(JSON.parse(JSON.stringify(e)));
  expect(saved.sites.at(-1)).toMatchObject({ result: "未到達", dry: 0 });
  expect(detect(saved, 100, "", "", true)).toContain("無収穫");
  record(
    saved,
    "ore",
    "pickup/1",
    "collect_item",
    b,
    { ...b, raw: 1 },
    true,
    100,
    200,
  );
  record(
    saved,
    "ore",
    "pickup/1",
    "collect_item",
    b,
    { ...b, raw: 1 },
    true,
    100,
    300,
  );
  expect(saved.sites[0]?.gained).toBe(1);
  expect(saved.alarm).toBe("");
  expect(saved.progress).toBe(200);
});
it("detects the 26-decision pause once but respects blocked rest and gaps", () => {
  const e = initial("overworld", 1);
  for (let i = 0; i < 26; i++) detect(e, 1 + i * 7300, "再開待ち", "", true);
  expect(e.switched).toBe(65701);
  expect(e.repeats).toBe(26);
  const other = initial("overworld", 1);
  for (const guard of ["睡眠", "退避", "停止", "製錬", "生育"])
    for (let i = 0; i < 26; i++)
      detect(other, other.last + 7000, "再開待ち", guard, true);
  expect(other.alarm).toBe("");
  expect(detect(other, other.last + 90000, "", "", true)).toBe("観測間隔超過");
});
it("revalidates both halves of a lit corridor without selecting on hidden ore", () => {
  const origin = { x: 0, y: 16, z: 0 };
  const e = initial("overworld", 1);
  const blocks = new Map<string, string>();
  const w = {
    block: (p: typeof origin) =>
      blocks.get([p.x, p.y, p.z].join()) ??
      (p.x === 0 && p.y >= 16 ? "air" : "stone"),
    blockLight: () => 10,
    safeApproach: () => true,
    visibleFloor: () => true,
  } as unknown as World;
  const step = () =>
    segment(
      w,
      { position: origin } as Context,
      { origin, dx: 1, dz: 0 },
      () => false,
      e,
    );
  const head = step();
  expect(head?.p.y).toBe(17);
  blocks.set("2,17,0", "iron_ore");
  expect(step()).toEqual(head);
  for (const h of ["lava", "chest", "air", "gravel"]) {
    blocks.set("2,17,0", h);
    expect(step()).toEqual(head);
  }
  blocks.set("2,17,0", "stone");
  blocks.set("1,17,0", "air");
  expect(step()?.p.y).toBe(16);
  blocks.set("1,16,0", "air");
  expect(step()?.kind).toBe("walk");
  blocks.set("1,15,0", "water");
  expect(step()).toBeUndefined();
});
it("checks visibility and retry without a lighting or hidden support veto", () => {
  const origin = { x: 0, y: 16, z: 0 };
  const branch = { origin, dx: 1, dz: 0 };
  const exp = initial("overworld", 1);
  let lit = false,
    solid = false,
    visible = false;
  const w = {
    block: (p: typeof origin) => {
      if (p.x === 0 && p.y >= 16) return "air";
      if (p.x === 1 && p.y === 15 && !solid) return "water";
      return "stone";
    },
    safeApproach: () => true,
    blockLight: () => (lit ? 10 : 0),
    visibleFloor: () => visible,
  } as unknown as World;
  const reasons: string[] = [];
  const next = () =>
    segment(
      w,
      { position: origin } as Context,
      branch,
      () => false,
      exp,
      (why) => reasons.push(why),
    );
  expect(next()).toBeUndefined();
  lit = true;
  expect(next()).toBeUndefined();
  visible = true;
  expect(next()?.kind).toBe("dig");
  solid = true;
  const action = next();
  if (action?.kind !== "dig") throw Error("no dig");
  exp.sites.push({
    key: address("probe", action.p),
    at: 1,
    visits: 1,
    dry: 1,
    cost: 0,
    food: 0,
    wear: 0,
    gained: 0,
    retry: Date.now() + 60000,
    result: "調査済み",
  });
  expect(next()).toBeUndefined();
  expect(reasons).toEqual([
    "次の岩面を視認できない",
    "次の岩面を視認できない",

    "同じ岩面の再調査待ち",
  ]);
});

it("does not infer a vein from stock, incomplete digs or a lapsed order", () => {
  const e = initial("overworld", 1);
  const held = { key: "branch/0/42/0/0/-1", retry: 900000 };
  e.dryPassages = [held];
  record(e, "stone", "dig/1", "dig", b, { ...b, raw: 1 }, true, 2, 3);
  record(e, "lost", "dig/2", "dig", b, undefined, true, 4, 5, false, true);
  record(e, "failed", "dig/3", "dig", b, b, false, 6, 7, false, true);
  record(
    e,
    "died",
    "dig/4",
    "dig",
    b,
    { ...b, health: 0 },
    true,
    8,
    9,
    false,
    true,
  );
  record(e, "late", "dig/5", "dig", b, b, true, 11, 10, false, true);
  expect(e.oreCutAt).toBeUndefined();
  detect(e, 12, "", "", false);
  expect(experience.parse(e).dryPassages).toEqual([held]);
});
it("records a later passive increase without assigning ore to a failed collection", () => {
  const e = initial("overworld", 1);
  const view = { ...b, raw: 17 };
  record(
    e,
    "failed",
    "pickup/1/2/3",
    "collect_item",
    view,
    view,
    false,
    1,
    2,
    true,
  );
  e.probes = 22;
  e.alarm = "無収穫の調査が継続";
  const retry = e.sites[0]?.retry;
  const evidence = {
    type: "passive_pickup" as const,
    item: "raw_iron",
    before: 17,
    after: 19,
    dimension: "overworld",
    at: new Date(3).toISOString(),
  };
  for (const changes of [
    { dimension: "nether" },
    { after: 17 },
    { item: "bread" },
    { at: "invalid" },
  ]) {
    expect(recordPassiveIron(e, { ...evidence, ...changes })).toBe(false);
    expect(e.progress).toBe(1);
  }
  expect(recordPassiveIron(e, evidence)).toBe(true);
  expect(e).toMatchObject({
    lastId: "failed",
    result: "回収失敗",
    progress: 3,
    probes: 0,
    alarm: "",
    incidental: { before: 17, after: 19 },
    sites: [{ gained: 0, retry }],
  });
  const restored = experience.parse(e);
  expect(recordPassiveIron(restored, evidence)).toBe(false);
  expect(restored).toEqual(e);
});

it("links to a single decision even at identical times and keeps operation ids private", () => {
  const store = CompanionStore.open(":memory:");
  const row = {
    at: 100,
    stage: "selection",
    reason: "調査",
  } as Provisioner["decisions"][number];
  const stock = { diamond: 2, diamond_sword: 1 };
  const before = observe({ stock, health: 20, food: 19 });
  expect(before.diamond).toBe(2);
  store.life.add(row, b);
  const next = store.life.add(row, before);
  if (!next) throw Error("no record");
  store.life.finish(next, {
    result: "確認",
    after: b,
    ended: 101,
    operations: [{ kind: "dig", status: "successful", id: "private" }],
  });
  const rows = store.life.read(100).entries;
  expect(rows[1]?.before.diamond).toBe(2);
  expect(rows[1]?.after?.diamond).toBe(0);
  expect(rows.map((r) => r.result)).toEqual([undefined, "確認"]);
  expect(JSON.stringify(rows)).not.toContain("private");
  store.close();
  expect(store.life.add(row, b)).toBeUndefined();
});

it("pages a busy history by time and row, even when one timestamp fills a page", () => {
  const store = CompanionStore.open(":memory:");
  try {
    const add = (at: number, reason: string) =>
      store.life.add(
        { at, stage: "selection", reason } as Provisioner["decisions"][number],
        b,
      );
    add(99, "earlier");
    add(300100, "later");
    for (let i = 0; i < 621; i++) add(200, String(i));
    add(100, "first");
    const a = store.life.read(100);
    expect(a.truncated).toBe(true);
    expect(a.entries[0]?.reason).toBe("first");
    expect(a.next).toBeDefined();
    const middle = store.life.read(100, a.next);
    const last = store.life.read(100, middle.next);
    expect([a, middle, last].map((x) => x.entries.length)).toEqual([
      250, 250, 122,
    ]);
    expect(last.truncated).toBe(false);
    expect(last.next).toBeUndefined();
    expect(
      [a, middle, last].flatMap((x) => x.entries.map((e) => e.reason)),
    ).toEqual(["first", ...Array.from({ length: 621 }, (_, i) => String(i))]);
    expect(() => store.life.read(300100, a.next)).toThrow();
  } finally {
    store.close();
  }
});

it("distinguishes missed writes, restarts and expiry across a page boundary", () => {
  const db = new Database(":memory:");
  try {
    db.exec(
      "CREATE TABLE life_decisions (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, boot INTEGER NOT NULL, missed INTEGER NOT NULL, payload TEXT NOT NULL, report TEXT)",
    );
    const archive = new Archive(db);
    const row = {
      at: 100,
      stage: "selection",
      reason: "調査",
      op: "dig",
    } as Provisioner["decisions"][number];
    for (let i = 0; i < 250; i++) archive.add(row, b);
    const before = archive.read(100);
    expect(before.next).toBeUndefined();
    db.pragma("query_only = ON");
    expect(archive.add(row, b)).toBeUndefined();
    expect(archive.read(100).lost).toBe(1);
    db.pragma("query_only = OFF");
    archive.add({ ...row, at: 62000 }, b);
    db.prepare("UPDATE life_decisions SET boot=1 WHERE seq<=250").run();
    const { next } = archive.read(100);
    const page = archive.read(100, next);
    expect(page.previous).toEqual({ boot: 1, at: 100 });
    expect(page.entries[0]?.boot).not.toBe(1);
    expect(page.entries[0]?.missed).toBe(1);
    expect(page.entries[0]?.result).toBeUndefined();
    expect(page.lost).toBe(0);
    db.prepare("DELETE FROM life_decisions WHERE seq<=?").run(next);
    expect(() => archive.read(100, next)).toThrow("Expired history page");
  } finally {
    db.close();
  }
});

it("preserves the first passage stop and its query cost through the decision archive", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  const world = {
    safeApproach: (p: typeof home) => p.x < 24,
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.z !== 0 || p.y < height) return "stone";
      if (p.y === height && [17, 30].includes(p.x)) return "torch";
      return "air";
    },
  };
  const c = {
    position: home,
    dimension: "overworld",
    tick: 500,
    food: 20,
    health: 20,
  } as Context;
  const trip = new Prospect();
  const w = world as unknown as World;
  const step = trip.plan(w, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("no landing");
  trip.recordResult(step, true);
  const origin = step.survey;
  trip.rememberBranch({ origin, dx: 0, dz: 1 }, true);
  const read = vi.spyOn(world, "block");
  const light = vi.spyOn(world, "blockLight");
  const safe = vi.spyOn(world, "safeApproach");
  const seen = vi.spyOn(world, "visibleFloor");
  const probes = [read, light, safe, seen];
  const low = { ...c, position: origin };
  const call = (checks?: DecisionChecks) => {
    probes.forEach((p) => p.mockClear());
    const action = trip.branchStep(w, low, (p) => p.z === 1, e, checks);
    return { action, counts: probes.map((p) => p.mock.calls.length) };
  };
  const checks = new DecisionChecks();
  const plain = call();
  expect(plain.action).toBeUndefined();
  expect(call(checks)).toEqual(plain);
  const store = CompanionStore.open(":memory:");
  try {
    store.life.add(
      {
        at: 100,
        stage: "selection",
        reason: "帰路",
        checks: checks.rows,
      } as Provisioner["decisions"][number],
      b,
    );
    expect(store.life.read(100).entries[0]?.checks).toEqual([
      {
        area: "掘進",
        detail: "次の掘進区間が保護範囲",
        blocked: true,
        count: 1,
      },
    ]);
  } finally {
    store.close();
  }
  const limit = new DecisionChecks();
  expect(
    trip.branchStep(
      w,
      { ...low, position: { ...origin, z: 9 } },
      () => false,
      e,
      limit,
    ),
  ).toBeUndefined();
  expect(limit.rows[0]?.detail).toBe("通路の足元または頭上に障害物");
  const clear = new DecisionChecks();
  expect(trip.branchStep(w, low, () => false, e, clear)?.kind).toBe("dig");
  expect(clear.rows).toEqual([]);
  expect(trip.returnLeg(w, low, home, () => false)?.returning).toBe(true);
});

it("keeps mining fresh faces over multiple return legs and retraces after a restart", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.depart = 1;
  e.alarm = "無収穫の調査が継続";
  const c = {
    position: home,
    dimension: e.dimension,
    tick: 500,
    food: 20,
    health: 20,
  } as Context;
  const trip = new Prospect();
  let closed = -1;
  const opened = new Set<string>();
  const world = {
    safeApproach: (p: typeof home) => p.x < 24,
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      if (p.z !== 0)
        return p.z !== closed && opened.has(address("open", p))
          ? "air"
          : "stone";
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.y < height) return "stone";
      return p.y === height && [17, 30].includes(p.x) ? "torch" : "air";
    },
  } as unknown as World;
  const step = trip.plan(world, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("missing landing");
  trip.recordResult(step, true);
  const origin = step.survey;
  const branch = { origin, dx: 0, dz: 1 };
  trip.rememberBranch(branch, true);
  const at = (z: number) => ({ ...c, position: { ...origin, z } });
  const next = (z: number) => trip.branchStep(world, at(z), () => false, e);
  for (let z = 0; z < 25; z++) {
    for (let j = 0; j < 2; j++) {
      const dig = next(z);
      expect(dig?.kind).toBe("dig");
      if (dig?.kind !== "dig") throw Error("missing cut");
      opened.add(address("open", dig.p));
      recordPassageCut(e, dig.branch);
      trip.rememberBranch(dig.branch, true);
    }
    const walk = next(z);
    if (walk?.kind !== "walk") throw Error("missing advance");
    expect(recordPassageWalk(e, branch, at(z), at(z + 1), walk.p)).toBe(true);
    trip.rememberBranch(walk.branch, true);
  }
  expect(opened.size).toBe(50);
  expect(next(25)?.kind).toBe("dig");
  expect(
    trip.branchStep(world, { ...at(25), food: 5 }, () => false, e),
  ).toMatchObject({ kind: "dig" });
  expect(trip.branchStep(world, at(25), (p) => p.z === 26, e)).toBeUndefined();
  const saved = experience.parse(e);
  const back = (z: number) => retrace(world, at(z), saved, () => false);
  expect(back(26)).toBeUndefined();
  const reloaded = new Prospect();
  const nearbyHome = { ...origin, y: origin.y + 15 };
  expect(
    reloaded.plan(
      world,
      at(25),
      nearbyHome,
      () => false,
      [],
      undefined,
      true,
      saved,
    ),
  ).toMatchObject({
    returning: true,
    via: true,
    retrace: true,
    survey: back(25),
  });
  expect(
    retrace(world, at(25), { ...saved, depart: Date.now() + 1 }, () => false),
  ).toBeUndefined();
  expect(
    recordPassageWalk(saved, branch, at(28), at(29), at(29).position),
  ).toBe(false);
  closed = 20;
  expect(next(25)?.kind).toBe("dig");
  expect(back(25)).toBeUndefined();
  closed = -1;
  let pos = 25,
    legs = 0;
  while (pos > 0) {
    const previous = back(pos);
    if (!previous || previous.z >= pos) throw Error("missing return leg");
    pos = previous.z;
    legs++;
  }
  expect(legs).toBeGreaterThan(1);
  expect(pos).toBe(0);
});

it("uses a lit intermediate face when the deeper route is exposed, even with an uncertain exit", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  let deeper = false;
  let exit = true;
  const world = {
    safeApproach: (p: typeof home) =>
      (deeper || p.x < 24) && (exit || p.x !== 14),
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.z !== 0 || p.y < height) return "stone";
      if (p.y === height && [17, 30].includes(p.x)) return "torch";
      return "air";
    },
  } as unknown as World;
  const c = {
    position: home,
    dimension: "overworld",
    tick: 500,
    food: 20,
    health: 20,
  } as Context;
  const trip = new Prospect();
  const step = trip.plan(world, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("no landing");
  expect(step.survey.x).toBe(17);
  trip.recordResult(step, true);
  const low = { ...c, position: step.survey };
  const attempt = () => trip.branchStep(world, low, () => false, e);
  const firstDig = attempt();
  if (firstDig?.kind !== "dig") throw Error("missing dig");
  const at = Date.now();
  const dry = experience.parse(e);
  record(
    dry,
    "down",
    "stairs/17/53/0",
    "move_to",
    b,
    b,
    true,
    at - 100,
    at - 90,
  );
  dry.passage = { ...firstDig.branch, at: at - 70 };
  record(dry, "dig", "probe/1", "dig", b, b, true, at - 80, at - 70);
  record(dry, "return", "home/return", "move_to", b, b, true, at - 60, at - 50);
  const resumed = experience.parse(JSON.parse(JSON.stringify(dry)));
  const processed = experience.parse(resumed);
  const prior = processed.dryPassages;
  const ingots = { ...b, ingots: 8 };
  const armor = { ...b, armor: 1, ingots: 0 };
  record(processed, "fire", "", "smelt", b, ingots, true, at, at + 1);
  record(processed, "chest", "", "craft", ingots, armor, true, at + 2, at + 3);
  record(
    processed,
    "wear",
    "",
    "equip",
    armor,
    { ...armor, worn: 1 },
    true,
    at + 4,
    at + 5,
  );
  expect(processed.dryPassages).toEqual(prior);
  expect(processed.emptyTrips).toBe(1);
  expect(processed.progress).toBe(at + 5);
  processed.alarm = "無収穫の調査が継続";
  expect(trip.branchStep(world, low, () => false, processed)?.p.z).toBe(-1);
  const only = trip.branchStep(world, low, (p) => p.z < 0, processed);
  expect(only?.p).toEqual(firstDig.p);
  record(
    processed,
    "find",
    "pickup/1",
    "collect_item",
    b,
    { ...b, raw: 1 },
    true,
    at + 6,
    at + 7,
  );
  expect(processed.dryPassages).toEqual(prior);
  expect(processed.emptyTrips).toBe(1);
  expect(processed.progress).toBe(at + 7);
  expect(processed.oreCutAt).toBeUndefined();
  // Do not restore the alarm just to make the alternate face selectable.
  processed.depart = at;
  processed.descended = true;
  expect(trip.branchStep(world, low, () => false, processed)?.p.z).toBe(-1);
  expect(trip.branchStep(world, low, (p) => p.z < 0, processed)?.p).toEqual(
    firstDig.p,
  );
  const otherFace = trip.branchStep(world, low, () => false, resumed);
  expect(otherFace?.kind).toBe("dig");
  expect(otherFace?.p).not.toEqual(firstDig.p);
  expect(resumed.passage).toEqual(dry.passage);
  expect(resumed.dryPassages).toHaveLength(1);
  for (const d of resumed.dryPassages ?? []) d.retry = at - 1;
  expect(trip.branchStep(world, low, () => false, resumed)?.p).toEqual(
    firstDig.p,
  );
  deeper = true;
  expect(attempt()).toBeUndefined();
  // Two arrivals without a yield: stop on the same verified route
  // before the depleted marker, and inspect a new visible face.
  for (const id of ["first", "second"])
    record(e, id, "stairs/30/40/0", "move_to", b, b, true, 1, 100);
  const alternate = new Prospect();
  const next = alternate.plan(
    world,
    c,
    home,
    () => false,
    [],
    undefined,
    true,
    e,
  );
  if (!next) throw Error("missing alternative");
  expect(next.alternativeLanding).toBe(true);
  expect(next.survey.x).toBeLessThan(30);
  alternate.recordResult(next, true);
  const other = { ...c, position: next.survey };
  expect(alternate.branchStep(world, other, () => false, e)?.kind).toBe("dig");
  expect(
    alternate.branchStep(world, other, (p) => p.x === next.survey.x, e),
  ).toBeUndefined();
  const wetNight = { ...other, tick: 17600, rain: true };
  for (const state of [{ ...other, tick: 7600 }, wetNight])
    expect(alternate.branchStep(world, state, () => false, e)).toEqual(
      alternate.branchStep(world, other, () => false, e),
    );
  expect(
    alternate.branchStep(
      { ...world, thunderstorm: () => true },
      wetNight,
      () => false,
      e,
    ),
  ).toMatchObject({ kind: "dig" });
  deeper = false;
  exit = false;
  expect(attempt()).toMatchObject({ kind: "dig" });
});

it("keeps access distinct from yield across delayed duplicate delivery and discharge", () => {
  const e = initial("overworld", 1);
  const land = (id: string, ok: boolean) =>
    record(e, id, "surface/site", "move_to", b, b, ok, 100, 200);
  land("a", false);
  land("b", true);
  expect(e.result).toBe("初回到達");
  land("c", true);
  land("a", false);
  expect(e.sites[0]).toMatchObject({
    visits: 3,
    dry: 2,
    result: "再訪・目標差分なし",
  });
  expect(e.progress).toBe(1);
  expect(
    assess(b, { ...b, health: 0, raw: 2 }, "collect_item", true, false),
  ).toBe("死亡・再照合");
  expect(assess(b, { ...b, ingots: 4 }, "craft", true, false)).toBe(
    "目標差分なし",
  );
  e.misses = 4;
  expect(detect(e, 300, "", "", true)).toBeTruthy();
  detect(e, 400, "", "", false);
  expect(detect(e, 500, "", "", true)).toBe("");
});
it("changes course after dry digs even across a surface detour and restart", () => {
  let e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  let n = 100;
  const act = (key: string, op = "move_to", after = b, ok = true) => {
    n += 10;
    return record(e, String(n), key, op, b, after, ok, n, n + 1);
  };
  for (const count of [18, 7]) {
    act("stairs/30/40/0");
    for (let i = 0; i < count; i++) act("probe/" + String(n), "dig");
    act("home/return", "move_to", b, false);
    expect(e.until).toBe(0);
    act("home/return");
    if (count === 18) {
      expect(e.emptyTrips).toBe(1);
      act("surface/detour");
      act("home/return");
      e = experience.parse(JSON.parse(JSON.stringify(e)));
    }
  }
  expect(e.probes).toBe(25);
  expect(e.until).toBe(n + 1 + 180000);
  expect(e.method).toBe("別の地表を調査");
  expect(act("surface/b", "move_to", b, false)).toBeUndefined();
  expect(act("surface/c")).toBe("地下から地表へ");
  expect(act("surface/d")).toBeUndefined();
  act("home/return");
  expect(act("surface/e")).toBeUndefined();
  act("pickup/1", "collect_item", { ...b, raw: 1 });
  expect(e.until).toBe(0);
  expect(e.emptyTrips).toBe(0);
  act("home/return");
  expect(e.method).toBe("製錬準備");
});
it("does not reuse a marked descent during a dry-trip hold despite extensive history", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  const world = {
    safeApproach: () => true,
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.z !== 0 || p.y < height) return "stone";
      if (p.y === height && p.x === 30) return "torch";
      return "air";
    },
  } as unknown as World;
  const c = {
    position: home,
    dimension: "overworld",
    tick: 500,
    food: 20,
    health: 20,
  } as Context;
  const recent = Array.from({ length: 18 }, (_, i) => ({ ...home, z: i + 12 }));
  const plan = () =>
    new Prospect().plan(
      world,
      c,
      home,
      () => false,
      recent,
      undefined,
      true,
      e,
    );
  e.until = Date.now() + 180000;
  expect(plan()?.stairSteps).toBeUndefined();
  e.until = Date.now() - 1;
  expect(plan()?.stairSteps).toBe(30);
});
it("keeps recent stair comparisons and retries through a full mining run and reload", () => {
  const at = Date.now();
  const e = initial("overworld", at - 600000);
  const stairs = "stairs/17/83/-18";
  let i = 0;
  const arrive = (key: string, t: number) =>
    record(e, String(++i), key, "move_to", b, b, true, t - 100, t);
  const dig = (offset: number, t: number) => {
    for (let x = offset; x < offset + 229; x++) {
      record(
        e,
        String(++i),
        "probe/" + String(x) + "/24/0",
        "dig",
        b,
        b,
        true,
        t - 1,
        t,
      );
    }
  };
  for (const t of [at - 480000, at - 450000, at - 420000]) arrive(stairs, t);
  record(
    e,
    String(++i),
    "probe/0/25/0",
    "dig",
    b,
    b,
    false,
    at - 10000,
    at - 9000,
  );
  dig(0, at - 1);
  const saved = experience.parse(JSON.parse(JSON.stringify(e)));
  expect(saved.sites).toHaveLength(128);
  expect(saved.sites[0]?.key).toBe("probe/228/24/0");
  expect(saved.sites.find((s) => s.key === stairs)).toMatchObject({
    visits: 3,
    dry: 3,
    retry: at + 480000,
  });
  expect(saved.sites.find((s) => s.key === "probe/0/25/0")?.retry).toBe(
    at + 51000,
  );
  record(saved, "return-to-tip", stairs, "move_to", b, b, true, at, at + 1);
  expect(saved.result).toBe("再訪・目標差分なし");
  expect(saved.sites[0]?.visits).toBe(4);
  dig(229, at + 500000);
  expect(e.sites.some((s) => s.key === stairs)).toBe(false);
  expect(e.sites.some((s) => s.key === "probe/0/25/0")).toBe(false);
  expect(e.sites).toHaveLength(128);
});

it("bounds the retained stairs without displacing the latest observations", () => {
  const now = Date.now();
  const e = initial("overworld", now - 1000);
  for (let i = 0; i < 130; i++) {
    record(
      e,
      String(i),
      "stairs/" + String(i) + "/24/0",
      "move_to",
      b,
      b,
      true,
      now - 1000 + i,
      now - 999 + i,
    );
  }
  expect(e.sites).toHaveLength(128);
  expect(e.sites.at(-1)?.key).toBe("stairs/2/24/0");
  for (let i = 0; i < 150; i++) {
    record(
      e,
      "cut-" + String(i),
      "probe/" + String(i) + "/24/0",
      "dig",
      b,
      b,
      true,
      now + i,
      now + i + 1,
    );
  }
  expect(e.sites).toHaveLength(128);
  expect(e.sites.filter((s) => s.key.startsWith("stairs/"))).toHaveLength(32);
  expect(e.sites.slice(0, 96).map((s) => s.key)).toEqual(
    Array.from({ length: 96 }, (_, i) => "probe/" + String(149 - i) + "/24/0"),
  );
});

it("passes over a repeatedly dry alternative for an unvisited safe landing on the same stair", () => {
  const home = { x: 0, y: 46, z: 0 };
  const c = {
    position: home,
    dimension: "overworld",
    tick: 400,
    food: 20,
    health: 20,
  } as Context;
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  const now = Date.now();
  let id = 0;
  for (const [x, visits] of [
    [30, 6],
    [28, 5],
    [27, 1],
  ] as const) {
    for (let i = 0; i < visits; i++) {
      record(
        e,
        String(++id),
        "stairs/" + String(x) + "/" + String(home.y - x) + "/0",
        "move_to",
        b,
        b,
        true,
        now - 500,
        now - 400,
      );
    }
  }
  let safe = true;
  const world = {
    block: (p: typeof home) => {
      const y = home.y - p.x;
      if (p.z !== 0 || p.y < y) return "stone";
      return p.x === 30 && p.y === y ? "torch" : "air";
    },
    blockLight: (p: typeof home) => (p.x === 26 ? 3 : 10),
    safeApproach: (p: typeof home, kind: string) =>
      kind !== "travel" || (safe && p.x !== 25),
  } as unknown as World;
  const plan = () =>
    new Prospect().plan(world, c, home, () => false, [], undefined, true, e);
  const next = plan();
  expect(next?.alternativeLanding).toBe(true);
  expect(next?.survey.x).toBe(24);
  expect(next?.stairSteps).toBe(24);
  // The last stop is still safe to reach, but all substitute work sites
  // are unsafe. Do not fall through to a temporarily retired work site.
  const onlyTip = () =>
    new Prospect().plan(
      { ...world, safeApproach: (p, kind) => kind !== "travel" || p.x === 30 },
      c,
      home,
      () => false,
      [],
      undefined,
      true,
      e,
    );
  expect(onlyTip()?.stairSteps).toBeUndefined();
  const tip = e.sites.find((s) => s.key === "stairs/30/16/0");
  if (!tip) throw Error("absent visit");
  tip.retry = now - 1;
  expect(onlyTip()?.stairSteps).toBe(30);
  safe = false;
  expect(plan()?.stairSteps).toBe(30);
});
it("cannot renew a dry descent's timeout by revisiting a surface site", () => {
  const e = initial("overworld", 1);
  e.alarm = "停滞";
  let t = 10;
  const visit = (site: string) => {
    const n = t++;
    record(e, String(n), site, "move_to", b, b, true, n, n + 1);
  };
  for (let i = 0; i < 2; i++) {
    visit("stairs/a");
    visit("home/return");
  }
  const deadline = e.until;
  expect(deadline).toBeGreaterThan(t);
  for (let i = 0; i < 4; i++) {
    visit("surface/a");
    visit("home/return");
  }
  expect(e.until).toBe(deadline);
});
it("requires a connected, safe and materially closer return after the timber trip", () => {
  const from = { x: 29, y: 70, z: 0 };
  const home = { ...from, x: 0 };
  const w = {
    block: (p: typeof home) =>
      p.z !== 0 ? "water" : p.y === 69 ? "stone" : "air",
    safeApproach: (p: typeof home) => p.x >= 16,
  } as unknown as World;
  expect(closerLeg(w, from, home, () => false)?.x).toBe(16);
  expect(closerLeg(w, from, home, (p) => p.x === 26)).toBeUndefined();
});
it("rechecks the last approach after reconnect and refuses a newly flooded crossing", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  const now = Date.now();
  record(e, "route", "stairs/17/67/0", "move_to", b, b, true, now - 5000, now);
  let flooded = false;
  const w = {
    block: (p: typeof home) =>
      p.z !== 0 || (flooded && p.x === 9)
        ? "water"
        : p.y === 69 - Math.min(3, Math.max(0, p.x - 4))
          ? "stone"
          : "air",
    blockLight: () => 10,
    safeApproach: () => true,
  } as unknown as World;
  const saved = experience.parse(JSON.parse(JSON.stringify(e)));
  expect(rememberedEntry(w, home, home, () => false, saved)?.steps).toBe(17);
  expect(
    rememberedEntry(w, home, home, (p) => p.x === 9, saved),
  ).toBeUndefined();
  flooded = true;
  expect(rememberedEntry(w, home, home, () => false, saved)).toBeUndefined();
});

it.each([3, 4, 5, 8])(
  "breaks a repeated %i-stop timber route only after two full laps",
  (size) => {
    let e = initial("overworld", 0);
    const stops = Array.from(
      { length: size },
      (_, i) => "timber/" + String(i) + "/90/0",
    );
    const path = ["timber/99/89/1", ...stops, ...stops];
    for (const [i, stop] of path.entries()) {
      expect(e.supply?.hold).toBeFalsy();
      record(
        e,
        String(i),
        stop,
        "move_to",
        b,
        b,
        true,
        i * 4000,
        i * 4000 + 1000,
      );
      e = experience.parse(JSON.parse(JSON.stringify(e)));
      expect(e.supply?.moves.length).toBeLessThanOrEqual(4);
    }
    expect(e.supply?.hold).toBe(stops[0]);
    expect(e.supply?.until).toBe(2 * size * 4000 + 121000);
    record(
      e,
      "log",
      "pickup/1/90/0",
      "collect_item",
      b,
      { ...b, logs: 1 },
      true,
      70000,
      71000,
    );
    expect(e.supply).toBeUndefined();
  },
);

it.each(["different", "gap", "wood", "storage", "failed", "work"])(
  "does not join separate timber routes across %s",
  (mode) => {
    const e = initial("overworld", 0);
    for (const [i, x] of [1, 2, 3, 4, 1, 2, 3, 4].entries()) {
      const split = i === 5;
      const stop =
        split && mode === "storage"
          ? "storage/2/90/0"
          : "timber/" + String(split && mode === "different" ? 9 : x) + "/90/0";
      const start = i * 4000 + (i >= 5 && mode === "gap" ? 35000 : 0);
      record(
        e,
        String(i),
        stop,
        split && mode === "work" ? "dig" : "move_to",
        b,
        split && mode === "wood" ? { ...b, logs: 1 } : b,
        !(split && mode === "failed"),
        start,
        start + 1000,
      );
    }
    expect(e.supply?.hold).toBeFalsy();
  },
);

it("keeps both timber shuttles suppressed until their own expiry or log pickup", () => {
  const e = initial("overworld", 0);
  for (const [i, x] of [1, 2, 1, 2, 3, 4, 3, 4].entries()) {
    record(
      e,
      String(i),
      "timber/" + String(x) + "/16/1",
      "move_to",
      b,
      b,
      true,
      i * 4000,
      i * 4000 + 1000,
    );
  }
  const saved = experience.parse(e);
  expect(saved.supply?.hold).toBe("timber/3/16/1");
  expect(saved.supply?.previous).toContainEqual({
    key: "timber/1/16/1",
    until: 133000,
  });
  const gained = { ...b, logs: 1 };
  record(
    saved,
    "picked",
    "pickup/4/16/1",
    "collect_item",
    b,
    gained,
    true,
    31000,
    32000,
  );
  expect(saved.supply).toBeUndefined();
});

it("interrupts repeated supply shuttles but not productive deliveries, gaps or missed arrivals", () => {
  for (const mode of ["shuttle", "delivery", "gap", "failed"]) {
    const e = initial("overworld", 0);
    for (let i = 0; i < 4; i++) {
      const time = i * (mode === "gap" ? 40000 : 5000);
      record(
        e,
        String(i),
        i % 2 ? "storage/2/70/0" : "timber/13/70/0",
        "move_to",
        b,
        b,
        mode !== "failed" || i !== 2,
        time,
        time + 1000,
      );
      if (mode === "delivery" && i === 1)
        record(
          e,
          "extra",
          "storage/2/70/0",
          "open_window",
          b,
          b,
          true,
          time + 1100,
          time + 1300,
        );
    }
    expect(e.supply?.hold === "timber/13/70/0").toBe(mode === "shuttle");
    expect(experience.parse(e)).toEqual(e);
  }
});

it.each(["repeat", "progress", "reroute", "delivery", "death"])(
  "recognizes timber returns after interrupted workshop travel: %s",
  (mode) => {
    const e = initial("overworld", 0);
    for (let i = 0; i < 4; i++) {
      const start = i * 5000;
      const back = i % 2 === 1;
      const reached = !back || mode === "progress";
      record(
        e,
        String(i),
        back
          ? "gallery/45/52/-6"
          : mode === "reroute" && i === 2
            ? "timber/48/18/-5"
            : "timber/43/19/-5",
        "move_to",
        b,
        reached ? b : mode === "death" ? { ...b, health: 0 } : undefined,
        reached,
        start,
        start + 1000,
      );
      if (i === 1 && mode === "delivery")
        record(
          e,
          "collected",
          "pickup/43/19/-5",
          "collect_item",
          b,
          b,
          true,
          start + 1100,
          start + 1400,
        );
    }
    expect(e.supply?.hold === "timber/43/19/-5").toBe(mode === "repeat");
    expect(experience.parse(e)).toEqual(e);
  },
);

it.each([
  ["retry after cooldown", 65000, true],
  ["relay limit", 90000, true],
  ["expired relay", 90001, false],
  ["reached relay", 5000, false],
  ["death", 5000, false],
  ["different waypoint", 5000, false],
  ["different relay", 5000, false],
  ["pickup", 5000, false],
  ["cooldown before retry", 5000, true],
  ["late return", 5000, false],
  ["ordinary gallery", 30001, false],
] as const)(
  "extends only gaps between a waypoint and a missed timber relay: %s",
  (mode, gap, suppress) => {
    const e = initial("overworld", 0);
    const timber = "timber/43/19/-5";
    const relay =
      mode === "ordinary gallery"
        ? "gallery/45/52/-6"
        : "timber-relay/45/52/-6";
    record(e, "out", timber, "move_to", b, b, true, 1000, 2000);
    const reached = mode === "reached relay";
    record(
      e,
      "back",
      relay,
      "move_to",
      b,
      reached ? b : mode === "death" ? { ...b, health: 0 } : undefined,
      reached,
      3000,
      4000,
    );
    if (mode === "pickup")
      record(
        e,
        "pickup",
        "pickup/43/19/-5",
        "collect_item",
        b,
        b,
        true,
        5000,
        6000,
      );
    const retry = 4000 + gap;
    record(
      e,
      "out-again",
      mode === "different waypoint" ? "timber/48/18/-5" : timber,
      "move_to",
      b,
      b,
      true,
      retry,
      retry + 1000,
    );
    expect(e.supply?.hold).toBe("");
    const back =
      retry +
      1000 +
      (mode === "late return"
        ? 90001
        : mode === "cooldown before retry"
          ? 61000
          : 30000);
    record(
      e,
      "back-again",
      mode === "different relay" ? "timber-relay/46/52/-6" : relay,
      "move_to",
      b,
      b,
      false,
      back,
      back + 1000,
    );
    expect(e.supply?.hold).toBe(suppress ? timber : "");
    if (suppress) expect(e.supply?.until).toBe(back + 1000 + 120000);
    expect(e.depart).toBeUndefined();
    expect(e.descended).toBeUndefined();
    expect(e.loop).toEqual([]);
    expect(e.sites.some((site) => site.key.startsWith("gallery/"))).toBe(
      mode === "ordinary gallery",
    );
    expect(experience.parse(e)).toEqual(e);
  },
);

it("bridges an open gallery without counting a proposal or a drop as walking", () => {
  const origin = { x: 0, y: 17, z: 0 },
    branch = { origin, dx: 1, dz: 0 };
  const memory = initial("overworld", 1);
  memory.depart = 1;
  const foot = { ...origin, x: 1 };
  const c = {
    position: origin,
    dimension: "overworld",
    stock: { cobblestone: 1 },
  } as unknown as Context;
  let floor: string | undefined = "air";
  const world = {
    block: (p: typeof origin) =>
      p.x === 1 && p.y === 16 ? floor : p.x >= 2 || p.y < 17 ? "stone" : "air",
    visibleFloor: () => floor !== "air",
    blockLight: () => 9,
  } as unknown as World;
  const next = (allowed = true, blocked = false) =>
    segment(
      world,
      c,
      branch,
      (p) => blocked && p.y === 16 && p.x === 1,
      memory,
      undefined,
      true,
      allowed,
    );
  expect(next()).toMatchObject({ kind: "bridge", p: foot });
  expect(next(false)).toBeUndefined();
  expect(next(true, true)).toBeUndefined();
  for (floor of ["water", "lava", "gravel", undefined])
    expect(next()).toBeUndefined();
  expect(
    recordPassageWalk(
      memory,
      branch,
      c,
      { ...c, position: { ...foot, y: 16 } },
      foot,
    ),
  ).toBe(false);
  expect(memory.passage).toBeUndefined();
  const arrived = { ...c, position: foot };
  for (floor of [
    "cobblestone",
    "cobbled_deepslate",
    "dirt",
    "stone",
    "blackstone",
    "netherrack",
  ]) {
    expect(next(false)?.kind).toBe("walk");
    expect(recordPassageWalk(memory, branch, c, arrived, foot)).toBe(true);
    expect(retrace(world, arrived, memory, () => false)).toEqual(origin);
  }
  floor = "air";
  expect(retrace(world, arrived, memory, () => false)).toBeUndefined();
});

it("offers light on the way forward without requiring a lit return path", () => {
  const origin = { x: 0, y: 17, z: 0 },
    branch = { origin, dx: 1, dz: 0 };
  const memory = initial("overworld", 1);
  let light = 0,
    bad = false;
  const world = {
    block: (p: typeof origin) =>
      p.y === 16 && bad && p.x === 1
        ? "water"
        : p.y === 17 && p.x === 1
          ? "torch"
          : p.y >= 17 && p.y <= 18 && p.x <= 1
            ? "air"
            : "stone",
    blockLight: (p: typeof origin) => (p.x === 1 ? light : 10),
    safeApproach: () => true,
    visibleFloor: () => true,
  } as unknown as World;
  const step = (x: number) =>
    segment(
      world,
      { position: { ...origin, x } } as Context,
      branch,
      () => false,
      memory,
    );
  expect(step(0)).toMatchObject({
    kind: "walk",
    evidence: "周囲の松明から光が届く経路を確認",
  });
  const original = world.block;
  world.block = (p) => (p.x === 1 && p.y === 17 ? "air" : original(p));
  expect(step(0)?.kind).toBe("light");
  expect(step(1)?.kind).toBe("dig");
  world.block = original;
  light = 14;
  expect(step(0)?.kind).toBe("walk");
  expect(step(1)?.kind).toBe("dig");
  bad = true;
  expect(step(1)?.kind).toBe("dig");
});

it("requires unbroken light from the current torch through a supported corridor", () => {
  const origin = { x: 0, y: 17, z: 0 };
  let obstruction = "air";
  let opening = false;
  const w = {
    block: (p: typeof origin) => {
      if (p.z !== 0 || p.y < 17 || p.y > 18) return "stone";
      if (p.x === 2 && !(opening && p.y === 18)) return obstruction;
      return p.x === 1 && p.y === 17 ? "torch" : "air";
    },
    safeApproach: () => true,
    visibleFloor: () => true,
    blockLight: (p: typeof origin) => (p.x === 0 ? 6 : null),
  } as unknown as World;
  const next = () =>
    segment(
      w,
      { position: { ...origin, x: 3 } } as Context,
      { origin, dx: 1, dz: 0 },
      () => false,
      initial("overworld", 1),
    );
  expect(next()?.kind).toBe("walk");
  for (obstruction of ["stone", "water", "gravel", "chest", ""])
    expect(next()?.kind).toBe("light");
  obstruction = "stone";
  opening = true;
  expect(next()?.kind).toBe("walk");
});

it("rechecks the entire mined corridor after reconnect and separates the landing from home", () => {
  const dimension = "overworld",
    origin = { x: 0, y: 31, z: 0 };
  const e = initial(dimension, 1);
  e.depart = 10;
  e.passage = { origin, dx: 1, dz: 0, at: 15 };
  const c = {
    position: { ...origin, x: 9 },
    dimension,
    tick: 7000,
    health: 20,
    food: 20,
  } as unknown as Context;
  let middle = "air";
  const w = {
    block: (p: typeof origin) =>
      p.y === 30 ? "stone" : p.x === 4 && p.y === 31 ? middle : "air",
    safeApproach: () => true,
    blockLight: () => 6,
  } as unknown as World;
  const saved = experience.parse(e);
  const check = () => retrace(w, c, saved, () => false);
  expect(check()).toEqual(origin);
  const trip = new Prospect();
  const step = trip.plan(
    w,
    c,
    { x: -32, y: 70, z: 0 },
    () => false,
    [c.position],
    undefined,
    true,
    saved,
  );
  expect(step).toMatchObject({
    survey: origin,
    returning: true,
    via: true,
    retrace: true,
  });
  if (step) trip.recordResult(step, true);
  expect(trip.returningToBase).toBe(true);
  for (middle of ["water", "stone", "lava"]) expect(check()).toBeUndefined();
  middle = "air";
  expect(retrace(w, c, saved, (p) => p.x === 4)).toBeUndefined();
  w.blockLight = () => 1;
  expect(check()).toEqual(origin);
  w.blockLight = () => 8;
  w.safeApproach = (p) => p.x !== 5;
  expect(check()).toEqual(origin);
  w.safeApproach = () => true;
  saved.depart = 30;
  expect(check()).toBeUndefined();
});

it.each([
  "arrived",
  "unconfirmed",
  "missed",
  "refill",
  "iron",
  "hungry",
  "no light",
  "return home",
] as const)(
  "gallery dead end defers only a confirmed horizontal return (%s)",
  async (mode) => {
    const origin = { x: 0, y: 16, z: 0 };
    const tip = { ...origin, x: 1 };
    const home = { ...origin, y: 80 };
    const branch = { origin, dx: 1, dz: 0 };
    const s = fieldRoom.parse({ landmarks: { home } });
    const e = initial("overworld", 1);
    e.depart = 1;
    e.descended = true;
    e.alarm = "無収穫の調査が継続";
    s.experience = e;
    const at = (position: typeof origin): Context => ({
      position,
      dimension: "overworld",
      health: 20,
      food: mode === "hungry" ? 6 : 20,
      tick: 500,
      day: 1,
      rain: false,
      away: true,
      stock: {
        torch: mode === "no light" ? 0 : 8,
        cooked_beef: 11,
        stone_pickaxe: 2,
      },
    });
    let position = tip;
    let sideVisible = false;
    const w: World = {
      context: () => at(position),
      recipe: () => undefined,
      blockLight: () => 10,
      visibleFloor: (p) => p.z === 0 || (sideVisible && p.z === 1),
      block: ({ x, y, z }) => {
        if (z === 0 && (x === 0 || x === 1)) {
          if (y === 15) return x === 1 ? "cobblestone" : "stone";
          if (y === 16 || y === 17) return "air";
        }
        return x === 0 && z === 1 ? "stone" : "cobblestone";
      },
    };
    const clear = () => false;
    expect(recordPassageWalk(e, branch, at(origin), at(tip), tip)).toBe(true);
    expect(segment(w, at(tip), branch, clear, e)).toBeUndefined();
    const trip = new Prospect();
    if (mode === "iron") e.oreCutAt = Date.now();
    const back = trip.plan(
      w,
      at(tip),
      home,
      clear,
      [],
      undefined,
      mode !== "return home",
      e,
    );
    expect(back).toMatchObject({ survey: origin, retrace: true });
    if (!back) throw Error("missing return to the gallery mouth");
    if (mode === "refill") Object.assign(back, { refillStep: "back" });
    const execute = vi.fn(async () => {
      if (mode !== "missed") position = origin;
      return mode === "unconfirmed" ? null : fieldView;
    });
    await new Provisioner().run(back, s, w, new Stores(), execute, () => true);
    expect(execute).toHaveBeenCalledTimes(1);
    if (mode !== "arrived") {
      expect(e.dryPassages).toBeUndefined();
      if (mode === "refill")
        expect(refillTarget(w, at(origin), e, clear, home)).toEqual({
          to: tip,
          step: "out",
        });
      return;
    }
    const saved = experience.parse(e);
    expect(saved.dryPassages?.map((d) => d.key)).toEqual([passageKey(branch)]);
    expect(saved.dryPassages?.[0]?.retry).toBeGreaterThan(Date.now());
    trip.resumeLevel(at(origin), home);
    const next = () => trip.branchStep(w, at(origin), clear, saved);
    expect(next()).toBeUndefined();
    expect(nearbyTip(w, at(origin), saved, clear)).toBeUndefined();
    sideVisible = true;
    expect(next()).toMatchObject({ kind: "dig", branch: { dx: 0, dz: 1 } });
    sideVisible = false;
    for (const d of saved.dryPassages ?? []) d.retry = Date.now() - 1;
    expect(next()).toMatchObject({ kind: "walk", p: tip });
    expect(nearbyTip(w, at(origin), saved, clear)).toEqual(tip);
  },
);

it("revalidates floor, headroom and protection on every return after an interruption", () => {
  const e = initial("overworld", 1);
  const origin = { x: 2, y: 24, z: 7 };
  e.depart = 1;
  e.passage = { origin, dx: -1, dz: 0, at: 2, walked: true };
  const saved = experience.parse(e);
  const c = {
    position: { ...origin, x: -3 },
    dimension: e.dimension,
  } as Context;
  let floor = "stone";
  let head = "air";
  const w = {
    block: (p: typeof origin) => {
      if (p.y === 23) return p.x === 0 ? floor : "stone";
      return p.y === 25 && p.x === 0 ? head : "air";
    },
    safeApproach: () => true,
    blockLight: () => 5,
  } as unknown as World;
  const back = (protectedY?: number) =>
    retrace(w, c, saved, (p) => p.x === 0 && p.y === protectedY);
  expect(back()).toEqual(origin);
  for (const y of [23, 24, 25]) expect(back(y)).toBeUndefined();
  for (floor of ["air", "water", "lava", "gravel"])
    expect(back()).toBeUndefined();
  floor = "stone";
  for (head of ["stone", "water", "lava"]) expect(back()).toBeUndefined();
  head = "air";
  expect(back()).toEqual(origin);
  expect(saved.passage).toEqual(e.passage);
  expect(saved.probes).toBe(0);
});

it("tries the actual route home when a partial ascent has no visible waypoint", () => {
  const home = { x: 45, y: 64, z: 0 },
    position = { x: 0, y: 20, z: 0 };
  const c = { dimension: "overworld", position, health: 4, food: 5 } as Context;
  const w = {
    block: () => undefined,
    safeApproach: () => false,
  } as unknown as World;
  const trip = new Prospect();
  for (const blocked of [false, true]) {
    const plans = [
      trip.plan(w, c, home, () => blocked, [position]),
      trip.returnLeg(w, c, home, () => blocked),
    ];
    for (const plan of plans) {
      if (blocked) expect(plan).toBeUndefined();
      else
        expect(plan).toMatchObject({
          survey: home,
          returning: true,
          op: { kind: "move_to" },
        });
    }
  }
});
it("takes a safe uphill leg even when the sixteen closest destinations are unsafe", () => {
  const from = { x: 0, y: 20, z: 0 },
    home = { x: 40, y: 60, z: 0 };
  let danger = 13;
  const w = {
    block: (p: typeof home) =>
      p.z !== 0 ? "air" : p.y < 20 + p.x ? "stone" : "air",
    blockLight: () => 8,
    safeApproach: vi.fn((p: typeof home) => p.x < danger),
  };
  const via = () => climbBack(w as unknown as World, from, home, () => false);
  expect(via()).toEqual({ x: 12, y: 32, z: 0 });
  expect(new Set(w.safeApproach.mock.calls.map(([p]) => p.x)).size).toBe(
    w.safeApproach.mock.calls.length,
  );
  danger = 3;
  expect(via()?.y).toBeGreaterThan(from.y);
  danger = 13;
  w.blockLight = () => 0;
  expect(via()?.y).toBeGreaterThan(from.y);
});

it("recovers a lit landing after direct ore work without trusting a stale branch", () => {
  const e = initial("overworld", 1);
  e.passage = { origin: { x: 0, y: 42, z: 1 }, dx: 1, dz: 0, at: 50 };
  const origin = { x: 0, y: 42, z: 0 };
  const c = {
    dimension: e.dimension,
    position: { ...origin, z: 7 },
  } as Context;
  const w = {
    block: (p: typeof origin) =>
      p.y === 41 ? "iron_ore" : p.z === 1 && p.y === 42 ? "torch" : "air",
    blockLight: () => 6,
    safeApproach: () => true,
  } as unknown as World;
  const back = () => retrace(w, c, experience.parse(e), () => false);
  record(e, "landing", "stairs/0/42/0", "move_to", b, b, true, 100, 110);
  expect(back()).toBeUndefined();
  record(e, "ore", "dig/0/41/9", "dig", b, b, true, 120, 130);
  expect(back()).toEqual(origin);
  expect(retrace(w, c, e, (p) => p.z === 3)).toBeUndefined();
  expect(retrace({ ...w, blockLight: () => 0 }, c, e, () => false)).toEqual(
    origin,
  );
  expect(
    retrace(
      { ...w, block: (p) => (p.z === 4 ? "lava" : w.block(p)) },
      c,
      e,
      () => false,
    ),
  ).toBeUndefined();
  expect(
    retrace(w, { ...c, position: { ...c.position, x: 1 } }, e, () => false),
  ).toBeUndefined();
  e.depart = 111;
  expect(back()).toBeUndefined();
  record(e, "miss", "stairs/0/42/1", "move_to", b, b, false, 140, 150);
  record(e, "another", "dig/0/41/8", "dig", b, b, true, 160, 170);
  expect(back()).toBeUndefined();
});

it("returns through a revisited passage after five walks and no dig, even after reconnect", () => {
  const e = initial("overworld", 1);
  record(e, "landing", "stairs/0/42/0", "move_to", b, b, true, 100, 110);
  const old = { origin: { x: 19, y: 22, z: 6 }, dx: 0, dz: -1, at: 55 };
  e.passage = old;
  const context = (z: number) =>
    ({
      dimension: e.dimension,
      position: { x: 0, y: 42, z },
      tick: 5964,
    }) as Context;
  const route = { origin: context(0).position, dx: 0, dz: -1 };
  const w = {
    block: (p: typeof route.origin) => (p.y === 41 ? "stone" : "air"),
    safeApproach: () => true,
    blockLight: () => 8,
  } as unknown as World;
  expect(retrace(w, context(-5), e, () => false)).toBeUndefined();
  for (const after of [
    context(0),
    context(-2),
    { ...context(-1), dimension: "the_nether" as const },
  ]) {
    expect(
      recordPassageWalk(e, route, context(0), after, context(-1).position),
    ).toBe(false);
    expect(e.passage).toEqual(old);
  }
  for (let z = 0; z > -5; z--)
    expect(
      recordPassageWalk(
        e,
        route,
        context(z),
        context(z - 1),
        context(z - 1).position,
      ),
    ).toBe(true);
  const saved = experience.parse(e);
  expect(retrace(w, context(-5), saved, () => false)).toEqual(route.origin);
  expect(retrace(w, context(-5), saved, (p) => p.z === -3)).toBeUndefined();
  expect(saved.probes).toBe(0);
  expect(saved.descended).toBe(true);
  const now = Date.now();
  const home = (state: typeof e, ok: boolean) =>
    record(
      state,
      ok ? "arrived" : "blocked",
      "home/return",
      "move_to",
      b,
      b,
      ok,
      now,
      now + 1,
    );
  home(saved, false);
  expect(saved.dryPassages).toBeUndefined();
  expect(retrace(w, context(-5), saved, () => false)).toEqual(route.origin);
  // A relay's return anchor is not evidence of prospecting. Nor should
  // a passage from an earlier trip or a verified iron cut cause a veto.
  const relay = experience.parse({ ...saved, passage: { ...route, at: now } });
  const stale = experience.parse({
    ...saved,
    passage: { ...saved.passage, at: 55 },
  });
  const found = experience.parse(saved);
  record(
    found,
    "iron",
    "pickup/1",
    "collect_item",
    b,
    { ...b, raw: 1 },
    true,
    now,
    now,
  );
  const worked = experience.parse(saved);
  record(worked, "vein", "dig/1", "dig", b, b, true, now, now, false, true);
  home(found, true);
  expect(found.dryPassages?.[0]?.key).toBe(passageKey(route));
  for (const state of [relay, stale, worked]) {
    home(state, true);
    expect(state.dryPassages).toBeUndefined();
  }
  home(saved, true);
  expect(saved.probes).toBe(0);
  expect(saved.dryPassages).toEqual([
    { key: "branch/0/42/0/0/-1", retry: now + 1 + 900000 },
  ]);
  expect(saved.method).toBe("既設坑道を再訪したが鉄鉱石の掘削未確認");
  expect(saved.passage).toEqual(e.passage);
});

it("temporarily avoids alternate trunks beyond failed banks without rejecting near-side logs or bridges", () => {
  const e = initial("overworld", 1);
  const p = (x: number, z = 0) => ({ x, y: 64, z });
  rememberBank(e, p(38), 1);
  rememberBank(e, p(-38), 2);
  const next = experience.parse(e);
  const blocked = (x: number, z = 0, name = "water", at = 50) =>
    beyondBank(next, p(0), p(x, z), at, () => name);
  expect(blocked(85, 12)).toBe(true);
  expect(blocked(-60)).toBe(true);
  expect(blocked(28)).toBe(false);
  expect(blocked(70, 31)).toBe(false);
  expect(blocked(70, 5, "oak_planks")).toBe(false);
  expect(blocked(70, 5, "water", 300002)).toBe(false);
});

it("returns from a distant field during an exploration pause, respecting unfinished work and disconnected ground", () => {
  const home = { x: 0, y: 65, z: 0 },
    position = { x: 44, y: 65, z: 0 },
    dimension = "overworld";
  const s = fieldRoom.parse({
    garden: {
      anchor: position,
      plots: [0, 1, 2, 3].map((z) => ({ ...position, z })),
      dimension,
    },
  });
  const c = {
    position,
    dimension,
    health: 20,
    food: 18,
    tick: 4550,
  } as Context;
  const w = {
    block: (p: typeof position) => (p.y < 65 ? "stone" : "air"),
    safeApproach: () => true,
  } as unknown as World;
  const next = () => fieldExit(s, w, c, home, () => false);
  expect(next()).toBeUndefined();
  s.experience = initial(dimension, 1);
  s.experience.side = { since: 1, until: 180001, steps: 9, reason: "探索休止" };
  expect(next()?.x).toBeLessThanOrEqual(40);
  s.replant = { dimension, position };
  expect(next()).toBeUndefined();
  delete s.replant;
  w.safeApproach = () => false;
  expect(next()?.x).toBe(26);
  w.safeApproach = () => true;
  w.block = (p) => (p.x === 43 ? "water" : p.y < 65 ? "stone" : "air");
  expect(next()).toBeUndefined();
});

it("leaves the middle of planted rows on foot without extending ordinary searches", () => {
  const home = { x: 0, y: 63, z: 0 };
  const anchor = { x: 44, y: 62, z: 0 };
  const dimension = "overworld";
  const s = fieldRoom.parse({
    garden: {
      anchor,
      plots: [0, 1, 2, 3].map((n) => ({ ...anchor, x: 44 - n })),
      dimension,
    },
  });
  s.experience = initial(dimension, 1);
  s.experience.side = { since: 1, until: 180001, steps: 9, reason: "探索休止" };
  const c = {
    position: { ...anchor, y: 62.9375 },
    dimension,
    tick: 13000,
  } as Context;
  let support = "farmland";
  const w = {
    block: (p: typeof home) => {
      if (p.z || p.x > anchor.x) return null;
      if (p.x < 41) return p.y === 62 ? "stone" : "air";
      if (p.y === 62) return p.x === 42 ? support : "farmland";
      return p.y === 63 && (p.x !== 42 || support === "farmland")
        ? "wheat"
        : "air";
    },
    safeApproach: () => true,
  } as unknown as World;
  const next = () => fieldExit(s, w, c, home, () => false);
  expect(next()?.x).toBeLessThanOrEqual(40);
  expect(fieldExit(s, w, c, home, (p) => p.x === 43)).toBeUndefined();
  expect(fieldExit(s, w, c, { ...home, x: 5 }, () => false)).toBeUndefined();
  for (support of ["water", "magma_block", "air"])
    expect(next()).toBeUndefined();
});

it("works a confirmed iron descent before the next stall without mining on a missed approach", () => {
  const home = { x: 0, y: 51, z: 0 };
  const landing = { x: 25, y: 26, z: 0 };
  const recent = Array.from({ length: 12 }, (_, i) => ({
    ...home,
    x: -20 - i,
  }));
  const w = {
    safeApproach: () => true,
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      const level = home.y - Math.min(25, Math.max(0, p.x));
      if (p.y < level || p.z !== 0) return "stone";
      if (p.x === 25 && p.y === level) return "torch";
      return "air";
    },
  } as unknown as World;
  const at = (position: typeof home) =>
    ({
      dimension: "overworld",
      food: 20,
      health: 20,
      tick: 1000,
      position,
    }) as Context;
  const trip = new Prospect(),
    e = initial("overworld", 1);
  const leg = trip.plan(
    w,
    at(home),
    home,
    () => false,
    recent,
    undefined,
    true,
    e,
  );
  if (!leg?.stairSteps) throw Error("no stairs");
  expect(leg.survey).toEqual(landing);
  expect(leg.op).toMatchObject({ kind: "move_to", range: 0.75 });
  const next = (p = landing, protect = false) =>
    trip.branchStep(w, at(p), (q) => protect && q.z !== 0, e);
  expect(next()).toBeUndefined();
  trip.recordResult(leg, true);
  expect(next()).toBeUndefined();
  record(e, "arrival", address("stairs", landing), "move_to", b, b, true, 2, 3);
  expect(e.alarm).toBe("");
  expect(next(home)).toBeUndefined();
  expect(next(landing, true)).toBeUndefined();
  e.until = Date.now() + 30000;
  expect(next()).toBeUndefined();
  e.until = 0;
  expect(next()).toMatchObject({ kind: "dig", p: { x: 25, y: 27, z: 1 } });
  trip.recordResult(leg, false);
  expect(next()).toBeUndefined();
});

it("inspects only witnessed adjacent rock on lit stairs and stops after two changes of footing", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  let exposed = false,
    lit = true,
    allowed = true,
    solid = false,
    current = 17;
  const world = {
    safeApproach: (p: typeof home, purpose: string) =>
      allowed || purpose !== "travel" || p.x === 17,
    visibleFloor: (p: typeof home) =>
      exposed && p.z === 1 && (p.x !== current || solid),
    blockLight: (p: typeof home) => (lit || p.x === 17 ? 10 : 2),
    block: (p: typeof home) => {
      const y = 70 - p.x;
      if (p.z === 0 && p.y >= y)
        return p.x === 17 && p.y === y ? "torch" : "air";
      if (p.z === 2 && (!solid || p.x === 17)) return "water";
      return "stone";
    },
  } as unknown as World;
  const c = {
    position: home,
    dimension: "overworld",
    tick: 400,
    food: 20,
    health: 20,
  } as Context;
  const trip = new Prospect();
  const start = trip.plan(world, c, home, () => false, [], undefined, true, e);
  if (!start) throw Error("no stop");
  trip.recordResult(start, true);
  const check = (position: typeof home) =>
    trip.branchStep(world, { ...c, position }, () => false, e);
  expect(check(start.survey)).toBeUndefined();
  exposed = true;
  lit = false;
  expect(check(start.survey)?.kind).toBe("inspect");
  lit = true;
  allowed = false;
  expect(check(start.survey)?.kind).toBe("inspect");
  allowed = true;
  const first = check(start.survey);
  if (first?.kind !== "inspect") throw Error("no inspection");
  expect(check(start.survey)).toEqual(first);
  const stop = (a: typeof first) =>
    trip.recordResult(
      {
        ...start,
        inspectFace: true,
        alternativeLanding: true,
        survey: a.p,
        stairSteps: a.steps,
      },
      true,
    );
  stop(first);
  solid = true;
  current = first.p.x;
  expect(check(first.p)?.kind).toBe("dig");
  solid = false;
  const second = check(first.p);
  if (second?.kind !== "inspect") throw Error("no second inspection");
  expect(second.p).not.toEqual(start.survey);
  stop(second);
  current = second.p.x;
  expect(check(second.p)).toBeUndefined();
  expect(e.probes).toBe(0);
  expect(
    trip.plan(
      world,
      { ...c, position: second.p },
      home,
      () => false,
      [],
      undefined,
      true,
      e,
    )?.returning,
  ).toBe(true);
});

it("leaves an exposed stair intact after the first cut and rechecks a witnessed alternative", () => {
  const start = { x: 0, y: 25, z: 0 },
    side = { ...start, z: 1 };
  const e = initial("overworld", 1);
  e.depart = 1;
  e.alarm = "無収穫の調査が継続";
  const c = {
    position: start,
    dimension: e.dimension,
    health: 20,
    food: 20,
  } as Context;
  let cut = false,
    visible = true;
  const w = {
    block: ({ x, y, z }: typeof start) => {
      if (x === 0 && (z === 0 || z === 1))
        return y === 24 ? "stone" : y >= 25 ? "air" : "cobblestone";
      if (x > 0 && x <= 3 && z === 0) {
        if (x === 1 && y === 26 && !cut) return "stone";
        if (y >= 25 + x) return "air";
        if (x === 1 && y === 25) return "stone";
      }
      return x === 0 && z === 2 && y === 26 ? "stone" : "cobblestone";
    },
    visibleFloor: (p: typeof start) => p.z !== 2 || visible,
  } as unknown as World;
  const trip = new Prospect();
  trip.resumeLevel(c, { ...start, y: 51 });
  const arrive = (survey: typeof start) =>
    trip.recordResult(
      {
        phase: "inspect",
        returning: false,
        survey,
        alternativeLanding: true,
        inspectFace: true,
        stairSteps: 1,
      },
      true,
    );
  arrive(start);
  const choose = (protectedWall = false) =>
    trip.branchStep(w, c, (p) => protectedWall && p.z === 2, e);
  const first = choose();
  expect(first).toMatchObject({ kind: "dig", p: { x: 1, y: 26, z: 0 } });
  if (first?.kind !== "dig") throw Error();
  cut = true;
  trip.rememberBranch(first.branch, true);
  expect(choose(true)).toBeUndefined();
  visible = false;
  expect(choose()).toBeUndefined();
  visible = true;
  e.until = Date.now() + 60000;
  expect(choose()).toBeUndefined();
  e.until = 0;
  expect(choose()).toMatchObject({ kind: "inspect", p: side, steps: 1 });
  arrive(side);
  const after = () =>
    trip.branchStep(w, { ...c, position: side }, () => false, e);
  visible = false;
  expect(after()).toBeUndefined();
  visible = true;
  expect(after()).toMatchObject({ kind: "dig", p: { x: 0, y: 26, z: 2 } });
});

it("prefers a workable visible wall without checking hidden blocks and verifies it again on arrival", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  const c = {
    position: home,
    dimension: "overworld",
    tick: 400,
    food: 20,
    health: 20,
  } as Context;
  let behind = "stone",
    exposed = true;
  const world = {
    safeApproach: () => true,
    visibleFloor: (p: typeof home) => p.z === 1 && p.x === 19 && exposed,
    blockLight: () => 10,
    block: (p: typeof home) => {
      const y = 70 - p.x;
      if (p.z === 0 && p.y >= y)
        return p.x === 17 && p.y === y ? "torch" : "air";
      if (p.z === 2) return p.x === 19 ? behind : "water";
      return "stone";
    },
  } as unknown as World;
  const trip = new Prospect();
  const start = trip.plan(world, c, home, () => false, [], undefined, true, e);
  if (!start) throw Error("no landing");
  trip.recordResult(start, true);
  const inspect = (protectedFace = false) =>
    trip.branchStep(
      world,
      { ...c, position: start.survey },
      (p) => protectedFace && p.x === 19 && p.z === 1,
      e,
    );
  const selected = inspect();
  expect(selected).toMatchObject({ kind: "inspect", p: { x: 19 }, steps: 2 });
  if (selected?.kind !== "inspect") throw Error("no inspection");
  behind = "iron_ore";
  expect(inspect()).toEqual(selected);
  expect(inspect(true)?.p.x).not.toBe(19);
  exposed = false;
  expect(inspect()?.p.x).not.toBe(19);
  exposed = true;
  trip.recordResult(
    {
      ...start,
      inspectFace: true,
      alternativeLanding: true,
      survey: selected.p,
      stairSteps: selected.steps,
    },
    true,
  );
  const arrive = () =>
    trip.branchStep(world, { ...c, position: selected.p }, () => false, e);
  expect(arrive()?.kind).toBe("dig");
  behind = "lava";
  expect(arrive()?.kind).toBe("dig");
  expect(e.probes).toBe(0);
});

it("respects a failed surface approach during early replanning until its retry time", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const home = { x: 0, y: 70, z: 0 };
    const e = initial("overworld", Date.now());
    const w = {
      block: (p: typeof home) => (p.y === 69 ? "grass_block" : "air"),
      safeApproach: () => true,
    } as unknown as World;
    const c = {
      position: home,
      dimension: "overworld",
      tick: 500,
      food: 20,
      health: 20,
    } as Context;
    const trip = new Prospect();
    const recent: (typeof home)[] = [];
    const out = trip.plan(w, c, home, () => false, recent);
    if (!out) throw Error("missing outbound leg");
    trip.recordResult(out, true, recent);
    const back = trip.plan(
      w,
      { ...c, position: out.survey, food: 13 },
      home,
      () => false,
      recent,
    );
    if (!back?.returning) throw Error("missing return");
    trip.recordResult(back, true, recent);
    vi.advanceTimersByTime(22000);
    const resume = () =>
      trip.reconsider(
        w,
        c,
        home,
        () => false,
        recent,
        () => true,
        true,
        undefined,
        false,
        e,
      );
    const original = resume();
    if (!original) throw Error("no safe sector");
    record(
      e,
      "failed",
      address("surface", original.survey),
      "move_to",
      b,
      b,
      false,
      Date.now() - 500,
      Date.now(),
    );
    const next = resume();
    expect(next).toBeDefined();
    expect(next?.survey).not.toEqual(original.survey);
    vi.advanceTimersByTime(60000);
    expect(resume()?.survey).toEqual(original.survey);
    expect(recent).toEqual([out.survey]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  [true, 0],
  [false, 0],
  [true, 1],
  [false, 1],
] as const)(
  "resumes a long gallery from a witnessed step after pickup (collected %s, cut height %i)",
  (collected, height) => {
    const origin = { x: 0, y: 42, z: 0 };
    const branch = { origin, dx: -1, dz: 0 };
    const e = initial("overworld", 1);
    e.depart = 100;
    e.passage = { ...branch, walked: true, walkedTo: 12, at: 150 };
    const here = { ...origin, x: -13 };
    const c = {
      dimension: e.dimension,
      position: { ...here, x: -12.2 },
    } as Context;
    const w = {
      block: (p: typeof origin) => (p.y === 41 || p.x < -13 ? "stone" : "air"),
      visibleFloor: () => true,
    } as unknown as World;
    const clear = () => false;
    const next = () => segment(w, c, branch, clear, e);
    record(
      e,
      "cut",
      address("probe", { ...here, y: here.y + height }),
      "dig",
      b,
      b,
      true,
      151,
      152,
    );
    record(
      e,
      "drop",
      address("pickup", here),
      "collect_item",
      b,
      collected ? b : undefined,
      collected,
      153,
      154,
    );
    expect(next()).toBeUndefined();
    // The next decision sees the settled position, which may differ from the pickup result.
    for (const position of [
      origin,
      { ...here, x: -14 },
      { ...here, z: 1 },
      { ...here, y: 41 },
    ]) {
      expect(reconcilePassageStep(w, { ...c, position }, e, clear)).toBe(false);
    }
    expect(
      reconcilePassageStep(w, { ...c, dimension: "the_end" }, e, clear),
    ).toBe(false);
    expect(reconcilePassageStep(w, c, { ...e, depart: 153 }, clear)).toBe(
      false,
    );
    expect(reconcilePassageStep(w, c, { ...e, sites: [] }, clear)).toBe(false);
    expect(reconcilePassageStep(w, c, e, (p) => p.x === -13)).toBe(false);
    for (const floor of ["air", "water", null]) {
      const missing = {
        ...w,
        block: (p: typeof here) =>
          p.y === 41 && p.x === -13 ? floor : w.block(p),
      };
      expect(reconcilePassageStep(missing, c, e, clear)).toBe(false);
    }
    for (const y of [here.y, here.y + 1]) {
      const blocked = {
        ...w,
        block: (p: typeof here) =>
          p.x === here.x && p.y === y ? "stone" : w.block(p),
      };
      expect(reconcilePassageStep(blocked, c, e, clear)).toBe(false);
    }
    expect(e.passage.walkedTo).toBe(12);
    expect(reconcilePassageStep(w, c, e, clear)).toBe(true);
    expect(e.passage.walkedTo).toBe(13);
    expect(reconcilePassageStep(w, c, e, clear)).toBe(false);
    expect(next()).toMatchObject({ kind: "dig", p: { x: -14, y: 43 } });
    expect(retrace(w, c, e, clear)).toEqual({ ...origin, x: -4 });
  },
);

it("rechecks a single just-mined cell when pickup settles past the last walk", () => {
  const e = initial("overworld", 1);
  const origin = { x: 0, y: 42, z: 0 };
  e.depart = 100;
  e.passage = { origin, dx: 0, dz: 1, walked: true, walkedTo: 3, at: 150 };
  const c = {
    dimension: e.dimension,
    position: { ...origin, z: 4.19 },
  } as Context;
  const w = {
    block: (p: typeof origin) => (p.y === 41 ? "stone" : "air"),
    blockLight: () => 6,
    safeApproach: () => true,
  } as unknown as World;
  const back = () => retrace(w, c, experience.parse(e), () => false);
  expect(back()).toBeUndefined();
  record(e, "cut", "probe/0/42/4", "dig", b, b, true, 151, 152);
  expect(back()).toEqual(origin);
  expect(e.passage.walkedTo).toBe(3);
  expect(retrace(w, c, e, (p) => p.z === 4)).toBeUndefined();
  expect(
    retrace(
      { ...w, block: (p) => (p.z === 2 ? "stone" : w.block(p)) },
      c,
      e,
      () => false,
    ),
  ).toBeUndefined();
  expect(
    retrace(w, { ...c, position: { ...origin, z: 5 } }, e, () => false),
  ).toBeUndefined();
  expect(
    retrace(w, { ...c, position: { ...origin, x: 1, z: 4 } }, e, () => false),
  ).toBeUndefined();
  e.depart = 153;
  expect(back()).toBeUndefined();
});

it("can cut a visible face before proving its hidden surroundings or the ascent", () => {
  const origin = { x: 0, y: 12, z: 0 };
  const c = {
    position: origin,
    dimension: "overworld",
    health: 8,
    food: 5,
  } as Context;
  const w = {
    block: (p: typeof origin) =>
      p.x === 0 && p.y >= 12
        ? "air"
        : p.x === 1 && p.z === 0 && p.y <= 13
          ? "stone"
          : undefined,
    visibleFloor: () => true,
    blockLight: () => 0,
    safeApproach: () => false,
  } as unknown as World;
  const step = (deny: (p: typeof origin) => boolean) =>
    segment(w, c, { origin, dx: 1, dz: 0 }, deny, initial("overworld", 1));
  expect(step(() => false)?.kind).toBe("dig");
  expect(step((p) => p.x === 1)).toBeUndefined();
  w.visibleFloor = () => false;
  expect(step(() => false)).toBeUndefined();
});

it("preserves an intersecting stair tread instead of mining it as the next rock", () => {
  const origin = { x: 0, y: 12, z: 0 },
    c = { position: origin, dimension: "overworld" } as Context;
  const w = {
    block: (p: typeof origin) => (p.x > 0 && p.y <= 11 + p.x ? "stone" : "air"),
    visibleFloor: () => true,
  } as unknown as World;
  expect(
    segment(
      w,
      c,
      { origin, dx: 1, dz: 0 },
      () => false,
      initial("overworld", 1),
    ),
  ).toBeUndefined();
});

it("continues the latest failed return after a restart away from the last landing", () => {
  const home = { x: 0, y: 70, z: 0 };
  const c = {
    position: { x: 14, y: 26, z: 0 },
    dimension: "overworld",
    health: 20,
    food: 20,
  } as Context;
  const w = { block: () => "stone" } as unknown as World;
  const e = initial("overworld", 1);
  record(e, "descent", "stairs/22/26/0", "move_to", b, b, true, 10, 15);
  record(e, "miss", "home/return", "move_to", b, b, false, 20, 30);
  const back = (deny: boolean) =>
    new Prospect().plan(
      w,
      c,
      home,
      () => deny,
      [{ x: 22, y: 26, z: 0 }],
      undefined,
      true,
      experience.parse(e),
    );
  expect(back(false)).toMatchObject({ returning: true, survey: home });
  expect(back(true)).toBeUndefined();
});

it("moves from a spent gallery stop to a visible side wall and rechecks the face before cutting", () => {
  const home = { x: 0, y: 70, z: 0 };
  const low = { x: 17, y: 54, z: 0 };
  const stop = { ...low, x: 29 };
  const face = { ...stop, x: 31, y: 55, z: 1 };
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  let visible = true;
  const same = (a: typeof home, b: typeof home) =>
    address("test", a) === address("test", b);
  const w = {
    safeApproach: () => true,
    visibleFloor: (p: typeof home) =>
      visible && same({ ...p, y: p.y - 1 }, face),
    blockLight: () => 10,
    block: (p: typeof home) => {
      const floor = 69 - Math.min(16, Math.max(0, p.x - 1));
      if (p.y <= floor || p.z !== 0) return "stone";
      return p.y === floor + 1 && [17, 29].includes(p.x) ? "torch" : "air";
    },
  } as unknown as World;
  const trip = new Prospect();
  const at = (position: typeof home) =>
    ({
      position,
      dimension: "overworld",
      tick: 100,
      food: 20,
      health: 20,
    }) as Context;
  const recent = Array.from({ length: 12 }, (_, i) => ({
    ...home,
    x: -10 - i,
  }));
  const plan = (p: typeof home) =>
    trip.plan(w, at(p), home, () => false, recent, undefined, true, e);
  const approach = plan(home);
  if (!approach) throw Error("no approach");
  expect(approach.survey).toEqual(low);
  trip.recordResult(approach, true, recent);
  const gallery = plan(low);
  if (!gallery?.gallery) throw Error("no gallery");
  expect(gallery.survey).toEqual(stop);
  trip.recordResult(gallery, true, recent);
  const next = (p: typeof home, protectedFace = false) =>
    trip.branchStep(w, at(p), (q) => protectedFace && same(q, face), e);
  expect(next(stop, true)).toBeUndefined();
  visible = false;
  expect(next(stop)).toBeUndefined();
  visible = true;
  const step = next(stop);
  expect(step).toMatchObject({ kind: "inspect", steps: 2, p: { x: 31, z: 0 } });
  if (step?.kind !== "inspect") throw Error("no wall");
  trip.recordResult(
    {
      ...approach,
      survey: step.p,
      stairSteps: step.steps,
      inspectFace: true,
      alternativeLanding: true,
    },
    true,
    recent,
  );
  visible = false;
  expect(next(step.p)).toBeUndefined();
  visible = true;
  expect(next(step.p)).toMatchObject({ kind: "dig", p: face });
  expect(next(step.p, true)).toBeUndefined();
  // The old straight tunnel may still be walkable, although it led to
  // no iron. A visible side cut must win before committing to that walk.
  e.passage = {
    origin: step.p,
    dx: 1,
    dz: 0,
    walked: true,
    walkedTo: 6,
    at: Date.now(),
  };
  const reroute = (covered: boolean) =>
    trip.branchStep(
      {
        ...w,
        visibleFloor: (p) =>
          (p.x === 32 && p.z === 0) ||
          (!covered && same({ ...p, y: p.y - 1 }, face)),
      },
      at(step.p),
      () => false,
      e,
    );
  expect(reroute(false)).toMatchObject({ kind: "dig", p: face });
  expect(reroute(true)).toMatchObject({ kind: "walk", p: { x: 32, z: 0 } });
  expect(plan(step.p)?.returning).toBe(true);
  expect(e.probes).toBe(0);
});
it("cuts over 200 blocks through coal and two turns and retraces the actual route after reload", () => {
  const home = { x: 0, y: 70, z: 0 };
  const e = initial("overworld", 1);
  e.depart = 1;
  e.alarm = "無収穫の調査が継続";
  const c = {
    position: home,
    dimension: e.dimension,
    food: 20,
    health: 20,
  } as Context;
  const trip = new Prospect();
  const opened = new Set<string>();
  const world = {
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      if (p.z === 0) {
        const height = 70 - Math.max(0, Math.min(p.x, 32));
        if (p.y < height) return "stone";
        return p.y === height && [17, 30].includes(p.x) ? "torch" : "air";
      }
      if (opened.has(address("open", p))) return "air";
      if ((p.z === 26 && p.x === 30) || p.x === -11) return "bedrock";
      if (p.z === 12) return "coal_ore";
      if (p.z === 13) return "copper_ore";
      return "stone";
    },
  } as unknown as World;
  const step = trip.plan(world, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("missing landing");
  trip.recordResult(step, true);
  const origin = step.survey;
  trip.rememberBranch({ origin, dx: 0, dz: 1 }, true);
  let position = origin;
  const path = [position];
  for (let i = 0; i < 105; i++) {
    for (let j = 0; j < 2; j++) {
      const cut = trip.branchStep(world, { ...c, position }, () => false, e);
      if (cut?.kind !== "dig") throw Error("lost working face at " + String(i));
      opened.add(address("open", cut.p));
      recordPassageCut(e, cut.branch);
      trip.rememberBranch(cut.branch, true);
    }
    const move = trip.branchStep(world, { ...c, position }, () => false, e);
    if (move?.kind !== "walk") throw Error("no advance");
    expect(
      recordPassageWalk(
        e,
        move.branch,
        { ...c, position },
        { ...c, position: move.p },
        move.p,
      ),
    ).toBe(true);
    position = move.p;
    path.push(position);
  }
  expect(opened.size).toBe(210);
  const saved = experience.parse(JSON.parse(JSON.stringify(e)));
  expect(saved.passage?.turns).toHaveLength(2);
  expect(
    retrace(world, { ...c, position }, saved, (p) => p.z === position.z - 1),
  ).toBeUndefined();
  for (let i = path.length - 1; i > 0;) {
    const next = retrace(world, { ...c, position }, saved, () => false);
    if (!next) throw Error("no return step at " + String(i));
    const back = path.findIndex(
      (p) => p.x === next.x && p.y === next.y && p.z === next.z,
    );
    expect(back).toBeGreaterThanOrEqual(0);
    expect(back).toBeLessThan(i);
    i = back;
    position = next;
  }
  expect(position).toEqual(origin);
});

it("gallery retrace keeps the first descent and escape but avoids repeating a flooded dead end", () => {
  const a = { x: 0, y: 17, z: 0 };
  const b = { x: 0, y: 16, z: 1 };
  const home = { ...a, y: 80 };
  const e = initial("overworld", 1);
  e.depart = 1;
  e.descended = true;
  e.probes = 4;
  e.alarm = "無収穫の調査が継続";
  const upper: Context = {
    position: a,
    dimension: "overworld",
    day: 1,
    tick: 500,
    away: true,
    rain: false,
    health: 20,
    food: 20,
    stock: { stone_pickaxe: 2, torch: 8, cooked_beef: 12, cobblestone: 6 },
  };
  const lower = { ...upper, position: b };
  const w: World = {
    context: () => upper,
    recipe: () => undefined,
    block: ({ x, y, z }: typeof a) => {
      if (x === 0 && (z === 0 || z === 1))
        return y >= (z === 0 ? a.y : b.y) && y <= 19 ? "air" : "stone";
      if (x === 0 && z === 2)
        return y === 16 ? "water" : y === 17 ? "air" : "stone";
      if (z === 1 && Math.abs(x) === 1) return x < 0 ? "gravel" : "water";
      return "stone";
    },
    visibleFloor: (p: typeof a) => p.z === 1,
    blockLight: () => 10,
  };
  const branch = { origin: a, dx: 0, dz: 1 };
  recordPassageCut(e, branch);
  for (const y of [16, 19, 17, 18])
    e.sites.push({
      key: address("probe", { ...b, y }),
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
  const clear = () => false;
  const trip = new Prospect();
  trip.resumeLevel(upper, home);
  const advance = (memory = e) =>
    trip.branchStep(w, upper, clear, memory, undefined, true, true);
  const support = (p: typeof b) =>
    p.x === b.x && p.z === b.z && p.y === b.y - 1;
  const gap = {
    ...w,
    block: (p: typeof b) => (support(p) ? "air" : w.block(p)),
  };
  expect(segment(gap, upper, branch, clear, e)).toBeUndefined();
  expect(segment(w, upper, branch, support, e)).toBeUndefined();
  expect(advance()).toMatchObject({ kind: "walk", p: b });
  expect(recordPassageWalk(e, branch, upper, lower, b)).toBe(true);
  expect(e.passage).toMatchObject({ origin: b, turns: [a], walked: true });
  trip.resumeLevel(lower, home);
  trip.rememberBranch({ ...branch, origin: b }, true);
  expect(trip.branchStep(w, lower, clear, e)).toBeUndefined();
  expect(retrace(w, lower, e, (p) => p.z === a.z)).toBeUndefined();
  const back = retrace(w, lower, e, clear);
  expect(back).toEqual(a);
  if (!back) throw Error("missing ascent");
  trip.resumeLevel({ ...lower, position: back }, home);
  expect(advance()).toBeUndefined();
  if (!e.passage) throw Error("missing descent history");
  const later = e.passage.at + 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(later);
  try {
    expect(advance({ ...e, progress: later })).toBeUndefined();
    expect(advance({ ...e, oreCutAt: later })).toMatchObject({
      kind: "walk",
      p: b,
    });
    // A new expedition needs its own confirmed cut, not the old probe.
    const next = { ...e, depart: later };
    expect(advance(next)?.kind).not.toBe("walk");
    next.sites = e.sites.map((site) => ({ ...site, at: later }));
    expect(advance(next)).toMatchObject({ kind: "walk", p: b });
  } finally {
    clock.mockRestore();
  }
});

it("descends from the first fresh cut and climbs the recorded steps after reload", () => {
  const e = initial("overworld", 1);
  e.depart = 1;
  e.probes = 1;
  e.alarm = "無収穫の調査が継続";
  const origin = { x: 0, y: 19, z: 0 };
  const c = { position: origin, dimension: e.dimension } as Context;
  const holes = new Set<string>();
  const w = {
    block: (p: typeof origin) =>
      (p.x === 0 && p.y >= 19) || holes.has(address("air", p))
        ? "air"
        : "stone",
    visibleFloor: () => true,
    blockLight: () => 10,
  } as unknown as World;
  const next = () =>
    segment(w, c, { origin: c.position, dx: 1, dz: 0 }, () => false, e);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 4; j++) {
      const cut = next();
      if (cut?.kind !== "dig") throw Error("missing cut");
      if (j === 2) {
        expect(cut.p.y).toBe(c.position.y + 2);
        const support = { ...cut.p, y: c.position.y - 2 };
        for (const gap of ["water", "air", "lava", null]) {
          const broken = {
            ...w,
            block: (p: typeof origin) =>
              address("floor", p) === address("floor", support)
                ? gap
                : w.block(p),
          };
          const crown = { ...cut.p, y: c.position.y + 2 };
          expect(segment(broken, c, cut.branch, () => false, e)).toMatchObject({
            kind: "dig",
            p: crown,
          });
          holes.add(address("air", crown));
          expect(segment(broken, c, cut.branch, () => false, e)?.kind).toBe(
            "walk",
          );
          holes.delete(address("air", crown));
        }
        e.probes = 0;
        expect(next()).toMatchObject({
          kind: "dig",
          p: { ...cut.p, y: c.position.y + 2 },
        });
        e.probes = 1;
      }
      if (j === 3) expect(cut.p.y).toBe(c.position.y - 1);
      holes.add(address("air", cut.p));
      recordPassageCut(e, cut.branch);
      e.sites.push({
        key: address("probe", cut.p),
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
    }
    const step = next();
    if (step?.kind !== "walk") throw Error("missing descent");
    expect(step.p.y).toBe(c.position.y - 1);
    for (const column of [c.position, step.p]) {
      for (let y = c.position.y; y <= c.position.y + 2; y++)
        expect(w.block({ ...column, y })).toBe("air");
      expect(w.block({ ...column, y: column.y - 1 })).toBe("stone");
    }
    expect(
      recordPassageWalk(e, step.branch, c, { ...c, position: step.p }, step.p),
    ).toBe(true);
    c.position = step.p;
  }
  expect(c.position.y).toBe(16);
  // The first horizontal step on this level has not happened yet.
  const down = { origin: c.position, dx: 1, dz: 0 };
  expect(
    crosscut(w, c, down, () => false, { ...e, passage: undefined }),
  ).toBeUndefined();
  expect(crosscut(w, c, down, (p) => p.z !== 0, e)).toBeUndefined();
  const side = crosscut(w, c, down, () => false, e);
  if (side?.kind !== "dig") throw Error("no side cut at confirmed landing");
  const turned = experience.parse(e);
  recordPassageCut(turned, side.branch);
  expect(turned.passage?.turns).toEqual(e.passage?.turns);
  expect(retrace(w, c, turned, () => false)).toEqual({ x: 2, y: 17, z: 0 });
  const saved = experience.parse(e);
  expect(retrace(w, c, saved, (p) => p.y === 18)).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    const back = retrace(w, c, saved, () => false);
    if (!back) throw Error("lost ascent");
    if (!saved.passage) throw Error("lost route");
    (saved.passage.refill ??= []).push(c.position);
    c.position = back;
  }
  expect(c.position).toEqual(origin);
  const trip = experience.parse(saved);
  const work = { ...origin, z: 2 };
  const resume = () => refillTarget(w, c, trip, () => false, work);
  c.position = work;
  expect(resume()).toEqual({ to: origin, step: "join" });
  c.position = origin;
  expect(refillTarget(w, c, trip, () => true, work)).toBeUndefined();
  expect(
    refillTarget(
      w,
      c,
      { ...trip, depart: Date.now() + 1000 },
      () => false,
      work,
    ),
  ).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    const leg = resume();
    if (leg?.step !== "out") throw Error("lost route after refill");
    c.position = leg.to;
    trip.passage?.refill?.pop();
  }
  expect(c.position.y).toBe(16);
  expect(resume()).toBeUndefined();
  expect(next()?.kind).toBe("dig");
});

it("spaces parallel cuts on both sides of a landing and turns an active branch away from a known run", () => {
  const home = { x: 0, y: 70, z: 0 };
  const c = {
    position: home,
    dimension: "overworld",
    food: 20,
    health: 20,
  } as Context;
  const e = initial("overworld", 1);
  e.alarm = "無収穫の調査が継続";
  e.depart = 1;
  const trip = new Prospect();
  const stairs = {
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof home) => {
      const height = 70 - Math.max(0, Math.min(p.x, 32));
      if (p.z !== 0 || p.y < height) return "stone";
      return p.y === height && [17, 30].includes(p.x) ? "torch" : "air";
    },
  } as unknown as World;
  const step = trip.plan(stairs, c, home, () => false, [], undefined, true, e);
  if (!step) throw Error("no landing");
  trip.recordResult({ ...step, gallery: true }, true);
  const origin = step.survey;
  const low = { ...c, position: origin };
  const world = {
    ...stairs,
    block: (p: typeof home) =>
      p.x === origin.x && p.z === origin.z && p.y >= origin.y ? "air" : "stone",
  } as World;
  const straight = { origin, dx: 1, dz: 0 };
  const select = () =>
    trip.branchStep(world, low, () => false, experience.parse(e));
  const run = {
    alongX: true,
    line: origin.z + 1,
    low: origin.x,
    high: origin.x + 5,
    y: origin.y,
  };
  expect(select()).toMatchObject({ kind: "dig", branch: { dx: 1 } });
  for (const gap of [1, -1, 2, -2]) {
    e.galleries = [{ ...run, line: origin.z + gap }];
    expect(select()).toMatchObject({ kind: "dig", branch: { dx: -1 } });
  }
  for (const dy of [-2, -1, 1, 2]) {
    for (const gap of [-2, -1, 1, 2]) {
      e.galleries = [{ ...run, y: origin.y + dy, line: origin.z + gap }];
      expect(select()).toMatchObject({ kind: "dig", branch: { dx: -1 } });
    }
  }
  // The less-overlapping direction wins even if neither side is untouched.
  e.galleries = [
    { ...run, y: origin.y + 1 },
    { ...run, y: origin.y - 2, low: origin.x - 5, high: origin.x },
  ];
  expect(trip.branchStep(world, low, (p) => p.z !== origin.z, e)).toMatchObject(
    { kind: "dig", branch: { dx: -1 } },
  );
  const ore = {
    ...world,
    block: (p: typeof home) =>
      p.x === origin.x + 1 && p.y === origin.y + 1 && p.z === origin.z
        ? "copper_ore"
        : world.block(p),
  };
  expect(trip.branchStep(ore, low, () => false, e)).toMatchObject({
    kind: "dig",
    rock: "copper_ore",
  });
  for (const other of [
    { ...run, y: origin.y - 3 },
    { ...run, y: origin.y + 3 },
    { ...run, y: origin.y - 1, line: origin.z + 3 },
    { ...run, line: origin.z + 3 },
    { ...run, y: origin.y + 4 },
    { ...run, alongX: false },
  ]) {
    e.galleries = [other];
    expect(select()).toMatchObject({ kind: "dig", branch: { dx: 1 } });
  }
  e.galleries = [run];
  expect(
    trip.branchStep(world, low, (p) => p.z !== origin.z || p.x < origin.x, e),
  ).toMatchObject({ kind: "dig", branch: { dx: 1 } });
  const here = { ...origin, x: origin.x + 1 };
  expect(
    recordPassageWalk(e, straight, low, { ...c, position: here }, here),
  ).toBe(true);
  const saved = experience.parse(e);
  expect(saved.galleries).toHaveLength(2);
  trip.rememberBranch(straight, true);
  const side = {
    ...world,
    block: (p: typeof home) =>
      p.x === here.x && p.z === here.z && p.y >= here.y
        ? "air"
        : world.block(p),
  };
  const active = { ...c, position: here };
  expect(trip.branchStep(side, active, () => false, saved)).toMatchObject({
    kind: "dig",
    branch: { dz: 1 },
  });
  const staggered = { ...saved, galleries: [{ ...run, y: here.y - 1 }] };
  expect(trip.branchStep(side, active, () => false, staggered)).toMatchObject({
    kind: "dig",
    branch: { dz: 1 },
  });
  expect(
    trip.branchStep(side, active, (p) => p.z !== here.z, staggered),
  ).toMatchObject({ kind: "dig", branch: { dx: 1 } });
  const open = {
    ...side,
    block: (p: typeof home) =>
      p.x === here.x + 1 && p.z === here.z && p.y >= here.y
        ? "air"
        : side.block(p),
  };
  expect(trip.branchStep(open, active, () => false, saved)?.kind).toBe("walk");
});

it("uses nearby light off the branch axis and down a newly cut step", () => {
  const origin = { x: 0, y: 20, z: 0 };
  const branch = { origin, dx: 1, dz: 0 };
  const memory = initial("overworld", 1);
  const c = { position: origin, dimension: "overworld" } as Context;
  let torch = { x: -1, y: 20, z: 1 };
  let barrier: string | null = "air";
  let down = false;
  const w = {
    visibleFloor: () => true,
    blockLight: () => null,
    block: (p: typeof origin) => {
      if (p.y < 20)
        return down && p.y === 19 && p.x === 1 && p.z === 0 ? "air" : "stone";
      if (p.y > 21) return "stone";
      if (p.z === 2) return barrier;
      return address("p", p) === address("p", torch)
        ? "wall_torch"
        : "cave_air";
    },
  } as unknown as World;
  const next = () => segment(w, c, branch, () => false, memory);
  expect(next()?.kind).toBe("walk");
  torch = { x: 1, y: 20, z: 9 };
  expect(next()?.kind).toBe("walk");
  torch.z++;
  expect(next()?.kind).toBe("light");
  torch.z = 3;
  for (barrier of ["stone", null, "water"]) expect(next()?.kind).toBe("light");
  barrier = "air";
  down = true;
  memory.depart = 1;
  memory.alarm = "停滞";
  memory.probes = 80;
  memory.sites.push({
    key: address("probe", { x: 1, y: 19, z: 0 }),
    at: 2,
    result: "新しい岩面",
    retry: 0,
    cost: 0,
    food: 0,
    wear: 1,
    gained: 0,
    visits: 1,
    dry: 0,
  });
  expect(next()).toMatchObject({ kind: "walk", p: { y: 19 } });
  torch.z = 9;
  expect(next()?.kind).toBe("light");
});

it.each([
  [80, 25, true],
  [80, 16, true],
  [80, 15, false],
  [66, 14, true],
  [66, 11, false],
] as const)(
  "keeps usable landings from base %i at height %i",
  (y, level, allowed) => {
    const home = { x: 0, y, z: 0 };
    const e = initial("overworld", 1);
    e.galleries = [{ y: level, alongX: true, line: 0, low: 1, high: 4 }];
    const c = { dimension: e.dimension, position: home } as Context;
    expect(ironLandings(c, home, e, 10)).toHaveLength(allowed ? 2 : 0);
  },
);

it("ranks only walked iron landings and skips failed or unproductive visits", () => {
  const e = initial("overworld", 1);
  e.depart = 1;
  const home = { x: 0, y: 68, z: 0 },
    c = { dimension: e.dimension, position: { ...home, y: 52 } } as Context;
  e.galleries = [
    { y: 52, alongX: true, line: 2, low: 1, high: 2 },
    { y: 16, alongX: false, line: 3, low: 1, high: 5 },
  ];
  const near = { x: 3, y: 16, z: 1 },
    far = { ...near, z: 5 };
  expect(ironLandings(c, home, e, 10)).toEqual([near, far]);
  expect(ironLandings({ ...c, dimension: "the_nether" }, home, e, 10)).toEqual(
    [],
  );
  record(
    e,
    "miss",
    address("gallery", near),
    "move_to",
    b,
    undefined,
    false,
    10,
    20,
  );
  expect(ironLandings(c, home, e, 30)).toEqual([far]);
  record(e, "visit", address("gallery", far), "move_to", b, b, true, 30, 40);
  expect(ironLandings(c, home, e, 50)).toEqual([]);
});

it.each([
  "dry",
  "too long",
  "wall",
  "water",
  "protected",
  "visited",
  "failed",
  "adjacent",
  "unknown",
  "lower",
  "other dimension",
  "no departure",
] as const)("gallery transfer checks route and history (%s)", (mode) => {
  const e = initial("overworld", 1);
  if (mode !== "no departure") e.depart = 1;
  e.descended = true;
  const c = {
    dimension: mode === "other dimension" ? "the_nether" : "overworld",
    position: { x: 0, y: 16, z: 0 },
  } as Context;
  // A U-shaped tunnel puts the nearer end eight blocks away through rock,
  // but reaching it on foot takes 8 + 8 + 8 steps. The far end takes 28.
  const end = {
    x: 0,
    y: mode === "lower" ? 15 : 16,
    z: mode === "too long" ? 9 : 8,
  };
  e.galleries =
    mode === "adjacent"
      ? [{ y: 16, alongX: true, line: 0, low: 0, high: 1 }]
      : mode === "unknown"
        ? []
        : [{ y: end.y, alongX: true, line: end.z, low: -4, high: 0 }];
  const middle = (p: typeof end) => p.x === 8 && p.z === 4;
  const w: World = {
    context: () => c,
    recipe: () => undefined,
    visibleFloor: () => false,
    blockLight: () => 10,
    block: (p) => {
      const { x, y, z } = p;
      if (mode === "lower" && z === end.z && x >= -4 && x <= 0 && y === 15)
        return "air";
      if (y !== 16 && y !== 17) return "stone";
      if (middle(p)) {
        if (mode === "wall") return "stone";
        if (mode === "water" && y === 16) return "water";
      }
      return (z === 0 && x >= 0 && x <= 8) ||
        (x === 8 && z >= 0 && z <= end.z) ||
        (z === end.z && x >= -4 && x <= 8)
        ? "air"
        : "stone";
    },
  };
  const site = address("gallery", end);
  if (mode === "visited") {
    record(e, "first", site, "move_to", b, b, true, 10, 20);
    record(e, "again", site, "move_to", b, b, true, 30, 40);
  }
  if (mode === "failed")
    record(e, "miss", site, "move_to", b, undefined, false, 30, 40);
  const reject = (p: typeof end) => mode === "protected" && middle(p);
  const target = nearbyGallery(w, c, e, reject, 50);
  if (mode === "dry") expect(target).toEqual(end);
  else expect(target).toBeUndefined();
});

it.each([
  "adjacent",
  "only option",
  "two steps",
  "other level",
  "unconfirmed",
] as const)("gallery reentry avoids a redundant trip (%s)", (mode) => {
  const e = initial("overworld", 1);
  e.depart = 1;
  const home = { x: -136, y: 80, z: -20 };
  const c = { dimension: e.dimension, position: { ...home, y: 26 } } as Context;
  const first = { x: -131, y: 16, z: -20 };
  const next = { ...first, x: first.x + (mode === "two steps" ? 2 : 1) };
  const peer = { x: -136, y: 16, z: -2 };
  const run = {
    y: 16,
    alongX: true,
    line: first.z,
    low: first.x,
    high: next.x,
  };
  e.galleries = [run];
  if (mode !== "only option")
    e.galleries.push({ ...run, line: peer.z, low: peer.x, high: peer.x + 3 });
  const landed = mode === "other level" ? { ...first, y: 17 } : first;
  if (mode === "other level") e.galleries.push({ ...run, y: landed.y });
  record(
    e,
    "visit",
    address("gallery", landed),
    "move_to",
    b,
    mode === "unconfirmed" ? undefined : b,
    true,
    10,
    20,
  );
  const choices = ironLandings(c, home, e, 30);
  if (mode === "other level") {
    expect(choices.slice(0, 2)).toEqual([first, next]);
    return;
  }
  expect(choices).not.toContainEqual(first);
  if (mode === "only option") expect(choices).toEqual([next]);
  else if (mode === "adjacent") {
    expect(choices[0]).toEqual(peer);
    // A restricted peer must not eliminate the last usable route.
    expect(choices.at(-1)).toEqual(next);
    record(e, "remote-cut", address("probe", peer), "dig", b, b, true, 31, 32);
    expect(ironLandings(c, home, e, 33)[0]).toEqual(peer);
    record(e, "cut", address("probe", next), "dig", b, b, true, 34, 35);
    expect(ironLandings(c, home, e, 36).slice(0, 2)).toEqual([first, next]);
  } else expect(choices[0]).toEqual(next);
});

it("tries the other landing after returning without a cut and restores proximity after digging", () => {
  const e = initial("overworld", 1);
  const home = { x: 0, y: 51, z: 0 };
  const c = { dimension: e.dimension, position: home } as Context;
  const near = { x: 3, y: 16, z: 1 },
    far = { ...near, z: 5 };
  e.galleries = [{ y: 16, alongX: false, line: 3, low: 1, high: 5 }];
  record(e, "visit", address("gallery", near), "move_to", b, b, true, 10, 20);
  record(e, "back", "home/return", "move_to", b, b, true, 21, 30);
  e.depart = 31;
  expect(ironLandings(c, home, e, 32)).toEqual([far, near]);
  record(e, "cut", address("probe", far), "dig", b, b, true, 33, 34);
  expect(ironLandings(c, home, e, 35)).toEqual([near, far]);
});

it("finds another visible dry wall on the same level after leaving the axis", () => {
  const e = initial("overworld", 1);
  const home = { x: 0, y: 80, z: 0 };
  const c = {
    dimension: e.dimension,
    position: { x: 0, y: 16, z: 0 },
  } as Context;
  const w = {
    block: (p: { x: number; y: number; z: number }) =>
      p.y === 15 ? "stone" : p.x === 1 && p.z === 1 ? "andesite" : "air",
    visibleFloor: () => true,
  } as unknown as World;
  const p = nearbyWorkface(w, c, e, () => false, 20, home);
  expect(p?.y).toBe(16);
  expect(
    nearbyWorkface(
      { ...w, visibleFloor: () => false },
      c,
      e,
      () => false,
      20,
      home,
    ),
  ).toBeUndefined();
  expect(
    nearbyWorkface(w, c, e, (q) => q.x === 1 && q.z === 1, 20, home),
  ).toBeUndefined();
});

function lowWorkface(base: number, y: number) {
  const home = { x: 0, y: base, z: 0 };
  const stand = { x: 1, y, z: 0 };
  const e = initial("overworld", 1);
  e.depart = 2;
  e.descended = true;
  const c = {
    dimension: e.dimension,
    position: { x: 0, y: y + 1, z: 0 },
    food: 20,
    health: 20,
  } as Context;
  // One step down to the only visible wall. Both the current floor
  // and the block below it would support a further descent.
  const face = new Set([y, y + 1]);
  const w = {
    visibleFloor: () => true,
    blockLight: () => 10,
    block: (p: typeof stand) => {
      if (p.z !== 0 || p.x < 0 || p.x > 2) return "air";
      if (p.x === 0 && p.y === y) return "cobblestone";
      if (p.y < y || (p.x === 2 && face.has(p.y))) return "stone";
      return "air";
    },
  } as unknown as World;
  return { home, stand, c, e, w, face };
}

it("considers a visible two-block drop only on a stalled relay route", () => {
  const { home, c, e, w, stand } = lowWorkface(80, 14);
  c.position = { x: -1, y: 16, z: 0 };
  const world = {
    ...w,
    block: (p: typeof stand) => (p.x === 0 && p.y === 14 ? "air" : w.block(p)),
  };
  const find = (enabled: boolean, deny = false, visible = true, wet = false) =>
    nearbyWorkface(
      {
        ...world,
        block: (p) =>
          wet && p.x === 0 && p.y === 14 ? "water" : world.block(p),
        visibleFloor: (_, top) => !top || visible,
      },
      c,
      e,
      (p) => deny && p.x === 0,
      20,
      home,
      enabled,
    );
  expect(find(false)).toBeUndefined();
  expect(find(true)).toEqual(stand);
  expect(find(true, true)).toBeUndefined();
  expect(find(true, false, false)).toBeUndefined();
  expect(find(true, false, true, true)).toBeUndefined();
});

it.each([
  [80, 15, true],
  [80, 10, true],
  [80, 9, false],
  [60, 6, true],
  [60, 5, false],
] as const)("selects a low workface from home Y%i at Y%i", (base, y, ok) => {
  const { home, stand, c, e, w } = lowWorkface(base, y);
  const candidate = nearbyWorkface(w, c, e, () => false, 20, home);
  expect(candidate).toEqual(ok ? stand : undefined);
  expect(nearbyWorkface(w, c, e, (p) => p.x === 2, 20, home)).toBeUndefined();
});

it.each([
  [80, 17, "descend"],
  [80, 16, "level"],
  [80, 15, "level"],
  [80, 11, "level"],
  [80, 10, "level"],
  [80, 9, "stop"],
  [60, 6, "level"],
  [60, 5, "stop"],
] as const)("resumes a low workface from home Y%i at Y%i", (base, y, mode) => {
  const { home, stand, c, e, w, face } = lowWorkface(base, y);
  const trip = new Prospect();
  // Also revalidate an arrival selected before the height check.
  trip.recordResult(
    {
      phase: "resume",
      survey: stand,
      restartFrom: home,
      gallery: true,
      resumeFace: true,
      returning: false,
    },
    true,
    [],
    c.dimension,
  );
  const at = { ...c, position: stand };
  const next = () => trip.branchStep(w, at, () => false, e);
  if (mode === "stop") {
    expect(next()).toBeUndefined();
    return;
  }
  expect(trip.branchStep(w, at, (p) => p.x === 2, e)).toBeUndefined();
  for (const height of [y + 1, y]) {
    const cut = next();
    if (cut?.kind !== "dig") throw Error("missing horizontal cut");
    expect(cut.p).toEqual({ x: 2, y: height, z: 0 });
    face.delete(height);
    record(
      e,
      "cut" + String(height),
      address("probe", cut.p),
      "dig",
      b,
      b,
      true,
      3,
      4,
    );
    recordPassageCut(e, cut.branch);
    trip.rememberBranch(cut.branch, true);
  }
  const step = next();
  if (mode === "descend") {
    expect(step).toMatchObject({ kind: "dig", p: { x: 2, y: 16, z: 0 } });
    return;
  }
  if (step?.kind !== "walk") throw Error("missing horizontal advance");
  expect(step.p).toEqual({ x: 2, y, z: 0 });
  expect(
    recordPassageWalk(e, step.branch, at, { ...at, position: step.p }, step.p),
  ).toBe(true);
});

it("samples visible stone at spaced intervals and resumes the walked tip after a pickup", () => {
  const e = initial("overworld", 1);
  const b = { origin: { x: 0, y: 16, z: 0 }, dx: 1, dz: 0 };
  e.depart = 1;
  e.passage = { ...b, at: 2, walked: true, walkedTo: 3 };
  const c = {
    dimension: e.dimension,
    position: { x: 3, y: 16, z: 0 },
  } as Context;
  let depth = 0;
  const w = {
    block: (p: { y: number; z: number }) =>
      p.y < 16 || Math.abs(p.z) > depth ? "stone" : "air",
    visibleFloor: () => true,
  } as unknown as World;
  const sample = () => lateralSample(w, c, b, e, () => false);
  expect(sample()?.p).toEqual({ x: 3, y: 17, z: -1 });
  depth = 3;
  expect(sample()?.p.z).toBe(-4);
  expect(lateralSample(w, c, b, e, (p) => p.z < 0)?.p.z).toBe(4);
  expect(
    lateralSample({ ...w, visibleFloor: () => false }, c, b, e, () => false),
  ).toBeUndefined();
  depth = 4;
  expect(sample()).toBeUndefined();
  expect(nearbyTip(w, c, e, () => false)).toBeUndefined();
  c.position = { x: 4, y: 17, z: 1 };
  expect(nearbyTip(w, c, e, () => false)).toEqual({ x: 3, y: 16, z: 0 });
  expect(nearbyTip(w, c, e, () => true)).toBeUndefined();
  c.position = { x: 4, y: 16, z: 0 };
  e.passage.walkedTo = 4;
  depth = 0;
  expect(sample()).toBeUndefined();
});

it("cuts three levels in a new gallery without raising existing passages or cutting fixtures", () => {
  const origin = { x: 0, y: 16, z: 0 },
    branch = { origin, dx: 1, dz: 0 };
  const c = { dimension: "overworld", position: origin } as Context;
  const e = initial("overworld", 1);
  e.depart = 2;
  const face = new Map([
    [16, "stone"],
    [17, "stone"],
    [18, "stone"],
  ]);
  const w = {
    block: (p: typeof origin) =>
      p.y < 16 ? "stone" : p.x === 1 && !p.z ? (face.get(p.y) ?? "air") : "air",
    visibleFloor: () => true,
    blockLight: () => 12,
  } as unknown as World;
  const next = (protect = false) =>
    segment(w, c, branch, (p) => protect && p.y === 18, e);
  for (const y of [17, 16]) {
    const p = { x: 1, y, z: 0 };
    expect(next()).toMatchObject({ kind: "dig", p });
    face.delete(y);
    record(e, "cut" + String(y), address("probe", p), "dig", b, b, true, 5, 6);
  }
  expect(next(true)).toBeUndefined();
  face.set(18, "crafting_table");
  expect(next()?.kind).toBe("walk");
  face.set(18, "stone");
  expect(next()).toMatchObject({ kind: "dig", p: { x: 1, y: 18, z: 0 } });
  face.delete(18);
  expect(next()?.kind).toBe("walk");
  face.set(18, "stone");
  e.sites = [];
  expect(next()?.kind).toBe("walk");
});

it("uses connected mine legs during the failed home retry window and keeps the destination", () => {
  const home = { x: 54, y: 54, z: 0 };
  const c = {
    position: { x: 0.5, y: 20, z: 0.5 },
    dimension: "overworld",
    health: 20,
    food: 20,
  } as Context;
  const trip = new Prospect();
  const w = {
    block: (p: typeof home) =>
      p.z === 0 && p.x >= 0 && p.x <= 40 && p.y === 19 ? "deepslate" : "air",
    safeApproach: () => true,
  } as unknown as World;
  const retry = (deny: (p: typeof home) => boolean, until: number) =>
    trip.returnLeg(w, c, home, deny, (a) => a.survey.x < until);
  expect(retry(() => false, 55)).toMatchObject({
    survey: home,
    returning: true,
  });
  const step = retry(() => false, 54);
  expect(step).toMatchObject({
    returning: true,
    via: true,
    op: { kind: "move_to" },
  });
  if (!step) throw Error();
  expect(step.survey.x).toBeGreaterThan(6);
  expect(step.survey.x).toBeLessThanOrEqual(28);
  expect(retry(() => false, step.survey.x)?.survey.x).toBeLessThan(
    step.survey.x,
  );
  expect(retry((p) => p.x === 4, 54)).toBeUndefined();
  expect(retry(() => false, 1)).toBeUndefined();
  expect(retry((p) => p.x === 54, 54)).toBeUndefined();
  trip.recordResult(step, true);
  expect(trip.returningToBase).toBe(true);
  expect(retry(() => false, 55)?.survey).toEqual(home);
});

it.each([
  { x: 40, y: 54, z: 0 },
  { x: 18, y: 32, z: 0 },
])(
  "respects persisted travel misses at $x and unlocks the return on terrain change or expiry",
  (home) => {
    const c = {
      dimension: "overworld",
      position: { x: 0.5, y: 20, z: 0.5 },
      food: 20,
      health: 20,
    } as Context;
    let floor = "stone";
    const w = {
      block: (p: typeof home) =>
        p.x === home.x && p.y === home.y - 1
          ? floor
          : p.y === 19 && p.z === 0
            ? "stone"
            : "air",
    } as unknown as World;
    const state = fieldRoom.parse({});
    const action = new Prospect().returnLeg(w, c, home, () => false);
    if (!action?.op) throw Error();
    for (const now of [10, 20]) recordWork(state, w, c, action.op, false, now);
    const back = (now: number) =>
      new Prospect().plan(
        w,
        c,
        home,
        () => false,
        [c.position],
        undefined,
        true,
        undefined,
        undefined,
        (step) => !!step.op && !workRetry(state, w, c, step.op, now),
      );
    const via = back(21);
    expect(via?.via).toBe(true);
    if (!via?.op) throw Error();
    for (const now of [30, 40]) recordWork(state, w, c, via.op, false, now);
    expect(back(41)?.survey.x).toBeLessThan(via.survey.x);
    floor = "andesite";
    expect(back(42)?.survey).toEqual(home);
    floor = "stone";
    expect(back(300019)?.via).toBe(true);
    expect(back(300020)?.survey).toEqual(home);
  },
);
