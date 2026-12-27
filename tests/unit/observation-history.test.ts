import { it, expect, vi } from "vitest";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { Survey } from "../../src/minecraft/survey.js";
import { Recorder } from "../../src/dashboard/recorder.js";
import { DashboardHttpServer } from "../../src/dashboard/http-server.js";
function fixture() {
  let at = 1000,
    material = 1;
  const world = new Survey(
    () =>
      ({
        entity: { position: new Vec3(-1, 64, -1) },
        game: { minY: 0, height: 256 },
        registry: {
          blockCollisionShapes: { blocks: {}, shapes: {} },
          blocksByStateId: [
            { name: "air" },
            { name: "stone" },
            { name: "grass_block" },
          ],
        },
        world: {
          getColumnAt: (p: Vec3) =>
            p.x === -16 && p.z === -16
              ? { getBlockStateId: (v: Vec3) => (v.y === 63 ? material : 0) }
              : null,
        },
      }) as unknown as Bot,
    "test",
  );
  return {
    volume: () => world.volume(),
    live: () =>
      ({
        at,
        dimension: "overworld",
        entities: [],
        stock: {},
        ping: 12,
        position: { x: 0, y: 64, z: 0 },
        health: 20,
        food: 18,
      }) as unknown as ReturnType<Survey["live"]>,
    tick: (t: number, m = 1) => {
      at = t;
      material = m;
    },
  };
}
it("reconstructs old slabs independently, bounds retention and marks missing samples", () => {
  const r = new Recorder(),
    s = fixture(),
    status = () => ({ goal: "test" });
  r.capture(s, status);
  const first = r.read("?at=0");
  if (!first || !("rev" in first)) throw Error();
  expect(first.parts).toHaveLength(1);
  expect(first.parts?.[0]?.palette).toContain("stone");
  s.tick(1500);
  r.capture(s, status);
  expect(r.read("?at=0&rev=" + first.rev)).not.toHaveProperty("parts");
  s.tick(2000, 2);
  r.capture(s, status);
  expect(JSON.stringify(r.read("?at=2000"))).toContain("grass_block");
  expect(JSON.stringify(r.read("?at=1600"))).not.toContain("grass_block");
  expect(r.read("?at=500")).toMatchObject({ gap: true });
  r.capture(s, () => {
    throw Error();
  });
  expect(r.read("?at=0")).toMatchObject({ gap: true });
  s.tick(6000);
  r.capture(s, status);
  expect(r.read("?at=4000")).toMatchObject({ gap: true });
  expect(r.read("?at=0&at=0")).toBeNull();
  const small = new Recorder([], 1);
  for (let t = 1; t < 12; t++) {
    s.tick(t * 1000);
    small.capture(s, status);
  }
  expect(small.read("?at=0")).toMatchObject({
    first: 11000,
    parts: [{ x: -16 }],
  });
  small.close();
  expect(small.read("?at=0")).toEqual({ empty: true });
});
it("shares the enlarged terrain index until the last frame referring to it expires", () => {
  const s = fixture();
  const expanded = {
    live: s.live,
    volume: () => {
      const tile = s.volume()[0];
      if (!tile) throw Error("missing tile");
      return Array.from({ length: 196 }, (_, i) => ({ ...tile, x: 8 * i }));
    },
  };
  const r = new Recorder([], 60000);
  for (let i = 1; i <= 10; i++) {
    s.tick(i * 1000);
    r.capture(expanded, () => ({}));
  }
  expect(r.read("?at=0")).toMatchObject({ first: 1000, last: 10000 });
  for (let i = 11; i <= 16; i++) {
    s.tick(i * 1000, (i % 2) + 1);
    r.capture(expanded, () => ({}));
  }
  const current = r.read("?at=0");
  expect(current).toMatchObject({ last: 16000 });
  expect(JSON.stringify(current)).toContain("stone");
  expect(JSON.stringify(current)).not.toContain("grass_block");
});
it("follows explicit parents only and filters sensitive fields before retention", () => {
  const r = new Recorder(["synthetic-private"]);
  const a = r.event("LLM", "入力", {
    input: "synthetic-private",
    cookie: "hidden",
    text: "ok",
  });
  r.event("LLM", "別の判断", { text: "unrelated" });
  const b = r.event("操作", "移動", { ok: true }, a);
  const result = r.read("?event=" + String(b));
  expect(result).toMatchObject({
    chain: [{ id: b }, { id: a, data: { text: "ok" } }],
  });
  expect(JSON.stringify(result)).not.toMatch(
    /synthetic-private|hidden|unrelated/u,
  );
  for (let i = 0; i < 4100; i++) r.event("操作", "移動", {});
  expect(r.read("?event=" + String(a))).toEqual({ missing: true, chain: [] });
});
it.each([true, false])(
  "keeps detailed history behind owner auth even on loopback (%s)",
  async (enabled) => {
    const authToken = "synthetic-private-observation-test-value";
    const recorder = new Recorder();
    const life = vi.fn(() => ({ entries: [], next: 252 }));
    recorder.event("LLM", "入力", { text: "private-detail" });
    const server = new DashboardHttpServer({
      host: "127.0.0.1",
      port: 0,
      authToken: enabled ? authToken : undefined,
      recording: { recorder, status: vi.fn(), life },
      getSnapshot: () => {
        throw Error();
      },
    });
    try {
      await server.start();
      const base =
        "http://127.0.0.1:" +
        String(server.address()?.port) +
        "/api/history?event=1";
      expect((await fetch(base)).status).toBe(enabled ? 401 : 404);
      const res = await fetch(base, {
        headers: { Authorization: "Bearer " + authToken },
      });
      expect(res.status).toBe(enabled ? 200 : 404);
      expect((await res.text()).includes("private-detail")).toBe(enabled);
      const query = new URL("/api/life?from=100&after=1", base);
      const headers = { Authorization: "Bearer " + authToken };
      expect((await fetch(query)).status).toBe(enabled ? 401 : 404);
      expect(life).not.toHaveBeenCalled();
      if (enabled) {
        for (const invalid of ["0", "2.1", "-3", "NaN"]) {
          query.searchParams.set("after", invalid);
          expect((await fetch(query, { headers })).status).toBe(400);
        }
        expect(life).not.toHaveBeenCalled();
        query.searchParams.set("after", "251");
        expect((await fetch(query, { headers })).status).toBe(200);
        expect(life).toHaveBeenCalledWith(100, 251);
      }
    } finally {
      await server.close();
    }
  },
);

it("links playback to the prior frame without leaking later outcomes or crossing gaps", () => {
  const now = vi.spyOn(Date, "now");
  try {
    const r = new Recorder(),
      s = fixture();
    now.mockReturnValue(1000);
    r.capture(s, () => ({}));
    r.event("世界", "死亡", {});
    now.mockReturnValue(1500);
    s.tick(1500);
    r.capture(s, () => ({}));
    r.event("世界", "再出現", {});
    expect(r.read("?at=1100")).toMatchObject({
      at: 1000,
      next: 1500,
      events: [{ label: "死亡" }],
      death: 1000,
      nextEvent: 1500,
    });
    expect(r.read("?at=1500")).toMatchObject({
      previousEvent: 1000,
      previousStock: {},
      prev: 1000,
    });
    s.tick(6000);
    r.capture(s, () => ({}));
    expect(r.read("?at=6000")).toMatchObject({
      previousStock: null,
      points: [expect.any(Array)],
    });
  } finally {
    now.mockRestore();
  }
});

it("counts operations between samples, bounded by the displayed frame and any capture gap", () => {
  const now = vi.spyOn(Date, "now");
  try {
    const r = new Recorder(),
      s = fixture(),
      status = () => ({ running: true });
    now.mockReturnValue(1000);
    r.capture(s, status);
    now.mockReturnValue(1100);
    r.result("move_to", "successful", { note: "private detail" });
    now.mockReturnValue(1300);
    r.result("dig", "unverified", {});
    s.tick(1500);
    now.mockReturnValue(1500);
    r.capture(s, status);
    // Even events recorded in the same millisecond after capture belong to the next frame.
    r.result("look", "successful", {});
    now.mockReturnValue(1600);
    r.result("follow_owner", "interrupted", {});
    expect(r.read("?at=1400")).toMatchObject({ at: 1000, results: [] });
    const lite = r.read("?at=0&lite=1");
    expect(lite).toMatchObject({
      at: 1500,
      results: [
        { at: 1100, kind: "move_to", status: "successful" },
        { at: 1300, kind: "dig", status: "unverified" },
      ],
    });
    expect(lite).not.toHaveProperty("parts");
    expect(JSON.stringify(lite)).not.toContain("private detail");
    s.tick(2000);
    now.mockReturnValue(2000);
    r.capture(s, status);
    const end = r.read("?at=2000");
    expect(end && "results" in end && end.results.at(-1)).toEqual({
      at: 1600,
      kind: "follow_owner",
      status: "interrupted",
    });
    s.tick(5500);
    now.mockReturnValue(5500);
    r.capture(s, status);
    expect(r.read("?at=0")).toMatchObject({ results: [] });
  } finally {
    now.mockRestore();
  }
});

it("sends only changed columns, recovering a complete map for an expired revision", () => {
  const s = fixture(),
    r = new Recorder(),
    fixed = s.volume()[0];
  if (!fixed) throw Error();
  const expanded = {
    live: s.live,
    volume: () => [...s.volume(), { ...fixed, x: 0 }],
  };
  r.capture(expanded, () => ({}));
  const first = r.read("?at=0&delta=1");
  if (!first || !("rev" in first)) throw Error();
  expect(first.parts).toHaveLength(2);
  s.tick(2100, 2);
  r.capture(expanded, () => ({}));
  const next = r.read("?at=0&rev=" + first.rev + "&delta=1");
  if (!next || !("rev" in next)) throw Error();
  expect(next.parts).toHaveLength(1);
  expect(next.keys?.[1]).toEqual(first.keys?.[1]);
  expect(next.added).toEqual([next.keys?.[0]]);
  expect(r.read("?at=0&rev=" + "0".repeat(24) + "&delta=1")).toMatchObject({
    parts: [{ x: -16 }, { x: 0 }],
  });
});
it("keeps autonomous changes separate from completed or unrelated design counts", () => {
  const s = fixture(),
    r = new Recorder();
  const work = {
    activity: "timber",
    changes: 3,
    status: "active",
    origin: { x: 2 },
  };
  const mission = { matched: 5, status: "done", id: 4, total: 10 };
  const status = () => ({ work, mission });
  r.capture(s, status);
  s.tick(1500);
  work.changes++;
  r.capture(s, status);
  s.tick(2000);
  mission.status = "working";
  r.capture(s, status);
  s.tick(2500);
  mission.id++;
  r.capture(s, status);
  s.tick(3000);
  mission.total = 0;
  r.capture(s, status);
  const view = r.read("?at=0");
  if (!view || !("points" in view)) throw Error();
  expect(view.points.map((p) => p.slice(11))).toEqual([
    [3, 1000, 2],
    [4, 1000, 2],
    [5, 2000, 1],
    [5, 2500, 1],
    [-1, 3000, 0],
  ]);
  expect(view.points[0]?.[4]).toBe(-1);
  r.close();
});
it("locates the adjacent events of the selected type without replaying future labels", () => {
  const s = fixture(),
    r = new Recorder();
  const now = vi.spyOn(Date, "now");
  try {
    r.capture(s, () => ({}));
    for (const t of [1100, 1200, 1700, 1800]) {
      now.mockReturnValue(t);
      r.event(
        t === 1200 || t === 1700 ? "操作" : "結果",
        t > 1500 ? "future" : "past",
        {},
      );
    }
    s.tick(2000);
    r.capture(s, () => ({}));
    const frame = r.read("?at=1500");
    expect(frame).toMatchObject({
      bySource: {
        操作: { previous: 1200, next: 1700 },
        結果: { previous: 1100, next: 1800 },
      },
    });
    expect(JSON.stringify(frame)).not.toContain("future");
  } finally {
    now.mockRestore();
    r.close();
  }
});

it("retains the labels of fast operations in their own replay window without exposing private fields", () => {
  const now = vi.spyOn(Date, "now");
  try {
    const r = new Recorder(["synthetic-private"]),
      s = fixture();
    const status = () => ({ running: true, mission: { status: "done" } });
    now.mockReturnValue(1000);
    r.capture(s, status);
    now.mockReturnValue(1150);
    const task = {
      title: "拠点の修繕",
      phase: "地面の補修",
      trace: { other: "private trace" },
    };
    r.result(
      "place",
      "successful",
      { description: "private outcome" },
      undefined,
      task,
    );
    task.phase = "次の操作";
    now.mockReturnValue(1200);
    r.result("craft", "failed", {}, undefined, {
      title: "補給",
      phase: "synthetic-private",
    });
    s.tick(1500);
    now.mockReturnValue(1500);
    r.capture(s, status);
    expect(r.read("?at=1000")).toMatchObject({ results: [] });
    const lite = r.read("?at=0&lite=1");
    expect(lite && "results" in lite && lite.results).toEqual([
      {
        kind: "place",
        status: "successful",
        at: 1150,
        task: { title: "拠点の修繕", phase: "地面の補修" },
      },
      {
        kind: "craft",
        status: "failed",
        at: 1200,
        task: { title: "補給", phase: "[非表示]" },
      },
    ]);
    expect(JSON.stringify(lite)).not.toContain("private");
    s.tick(4000);
    now.mockReturnValue(4000);
    r.capture(s, status);
    expect(r.read("?at=0")).toMatchObject({ results: [] });
  } finally {
    now.mockRestore();
  }
});
