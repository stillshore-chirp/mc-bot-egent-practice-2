import { it, expect } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { Survey } from "../../src/minecraft/survey.js";

it("only discounts a distant floor-separated threat for a short sheltered bed approach", () => {
  const position = new Vec3(0.5, 65, 0.5);
  const drowned = {
    name: "drowned",
    type: "hostile",
    height: 1.9,
    position: new Vec3(7, 56, 1),
  };
  let covered = true,
    full = true;
  const bot = {
    registry: { entitiesByName: {} },
    entity: { position },
    entities: { 2: drowned },
    world: {
      raycast: (
        _a: Vec3,
        _b: Vec3,
        _c: number,
        match: (b: { shapes: number[][] }) => boolean,
      ) =>
        covered && match({ shapes: [[0, 0, 0, 1, full ? 1 : 0.5, 1]] })
          ? {}
          : null,
    },
  };
  const s = new Survey(() => bot as unknown as Bot, "test");
  const bed = new Vec3(3, 65, 1);
  expect(s.safeApproach(bed)).toBe(false);
  expect(s.safeApproach(bed, "rest")).toBe(true);
  expect(s.safeApproach(new Vec3(14, 65, 0), "rest")).toBe(false);
  covered = false;
  expect(s.safeApproach(bed, "rest")).toBe(false);
  covered = true;
  full = false;
  expect(s.safeApproach(bed, "rest")).toBe(false);
  full = true;
  drowned.position.y = 64;
  expect(s.safeApproach(bed, "rest")).toBe(false);
});
it("bounds terrain reads and differentiates missing, changed and sliced columns", () => {
  let roof = true,
    reads = 0;
  const bot = {
    entity: { position: new Vec3(0, 65, 0) },
    game: { dimension: "overworld", minY: -64, height: 384 },
    registry: {
      blocks: [{ name: "air" }, { name: "chest" }, { name: "stone" }],
    },
    world: {
      getColumnAt: (p: Vec3) =>
        p.x === -1 && p.z === 0
          ? {
              getBlockType: ({ x, y }: Vec3) => {
                reads++;
                if (x !== 15) throw Error();
                return roof && y === 68 ? 2 : y === 65 ? 1 : 0;
              },
            }
          : null,
    },
  };
  const survey = new Survey(() => bot as unknown as Bot, "test");
  const tile = (q: string) => survey.terrain(new URLSearchParams(q));
  expect(tile("x=200&z=0&cut=2")).toBeNull();
  expect(tile("x=0&z=0&cut=2&cut=2")).toBeNull();
  expect(reads).toBe(0);
  const first = tile("x=-16&z=0&cut=4");
  expect(first).toMatchObject({
    columns: [[-1, 68, 0, "stone"]],
    openings: [[-1, 65, 0, "chest"]],
  });
  expect(survey.block({ x: -1, y: 65, z: 0 })).toBe("chest");
  expect(survey.block({ x: -1, y: 67, z: 0 })).toBe("air");
  expect(survey.block({ x: 0, y: 65, z: 1 })).toBeNull();
  expect(survey.block({ x: -1, y: -80, z: 0 })).toBeNull();
  expect(tile("x=-16&z=0&cut=4&rev=" + (first?.rev ?? ""))).toEqual({
    rev: first?.rev,
  });
  expect(tile("x=-16&z=0&cut=1")).toMatchObject({
    features: [[-1, 65, 0, "chest"]],
  });
  roof = false;
  expect(tile("x=-16&z=0&cut=4&rev=" + (first?.rev ?? ""))).toMatchObject({
    columns: [[-1, 65, 0, "chest"]],
  });
});

it("records the head of a slept-in bed separately from a witnessed respawn and retires stale listeners", async () => {
  const { EventEmitter } = await import("node:events");
  const bed = new Vec3(6, 62, 8);
  function player() {
    return Object.assign(new EventEmitter(), {
      game: { dimension: "overworld" },
      entity: { position: bed },
      blockAt: (p: Vec3) =>
        p.equals(bed)
          ? {
              name: "red_bed",
              position: p,
              getProperties: () => ({ part: "foot", facing: "east" }),
            }
          : null,
    });
  }
  const first = player(),
    second = player();
  const survey = new Survey(() => first as unknown as Bot, "test");
  let saved: unknown;
  survey.useLandmarks({ home: { x: 0, y: 0, z: 0 } }, (s) => {
    saved = s;
  });
  survey.watch(first as unknown as Bot);
  first.emit("spawn");
  expect(saved).toBeUndefined();
  first.emit("sleep");
  expect(saved).toEqual({
    home: { x: 0, y: 0, z: 0 },
    bed: { x: 7, y: 62, z: 8 },
  });
  first.emit("death");
  first.entity.position = new Vec3(5.25, 62, 7.5);
  first.emit("spawn");
  expect(saved).toMatchObject({ respawn: { x: 5, y: 62, z: 7 } });
  survey.watch(second as unknown as Bot);
  first.emit("spawnReset");
  expect(saved).toMatchObject({ bed: { x: 7, y: 62, z: 8 } });
  second.emit("spawnReset");
  expect(saved).toEqual({
    home: { x: 0, y: 0, z: 0 },
    respawn: { x: 5, y: 62, z: 7 },
  });
});

it("leaves a covered cellar without ignoring an exposed section or another shooter", () => {
  const shooter = (x: number, z: number) => ({
    name: "pillager",
    type: "hostile",
    height: 1.95,
    position: new Vec3(x, 62, z),
  });
  const position = new Vec3(0.5, 65, 0.5);
  const entities = [shooter(-8, 0), shooter(-8, 1)];
  let gap = false;
  const s = new Survey(
    () =>
      ({
        registry: { entitiesByName: {} },
        entity: { position },
        entities,
        world: {
          raycast: (src: Vec3, dir: Vec3, len: number) =>
            gap && Math.abs(src.x + dir.x * len - 4.5) < 0.3 ? null : {},
        },
      }) as unknown as Bot,
    "test",
  );
  const safe = new Vec3(24, 65, 0);
  const decisions: string[] = [];
  const observe = () =>
    s.observeApproaches(
      (_, kind) => decisions.push(kind),
      () => {
        expect(s.safeApproach(safe)).toBe(true);
        expect(s.safeApproach(new Vec3(5, 63, 0), "supply")).toBe(true);
        expect(s.safeApproach(new Vec3(4, 65, 0), "supply")).toBe(true);
        expect(s.safeApproach(new Vec3(-24, 65, 0))).toBe(false);
        expect(s.safeApproach(new Vec3(24, 62, 0))).toBe(false);
        gap = true;
        expect(s.safeApproach(safe)).toBe(false);
        gap = false;
        entities.push(shooter(16, 0));
        expect(s.safeApproach(safe)).toBe(false);
      },
    );
  observe();
  expect(decisions).toEqual([
    "covered",
    "covered",
    "covered",
    "otherRisk",
    "otherRisk",
    "unshielded",
    "otherRisk",
  ]);
  expect(() =>
    s.observeApproaches(
      (_, kind) => decisions.push(kind),
      () => {
        throw Error("stop");
      },
    ),
  ).toThrow("stop");
  s.safeApproach(safe);
  expect(decisions).toHaveLength(7);
});

it("checks upper archers behind solid cover only on the verified ascent", () => {
  const enemy = {
    name: "skeleton",
    type: "hostile",
    height: 1.95,
    position: new Vec3(10, 73, 11),
  };
  const entities = [enemy];
  let gap = false;
  const s = new Survey(
    () =>
      ({
        registry: { entitiesByName: {} },
        entity: { position: new Vec3(0.5, 65, 0.5) },
        entities,
        world: {
          raycast: (src: Vec3, dir: Vec3, len: number) =>
            gap && Math.abs(src.x + dir.x * len - 5) < 0.6 ? null : {},
        },
      }) as unknown as Bot,
    "test",
  );
  const top = new Vec3(10, 75, 0);
  expect(s.safeApproach(top, "supply")).toBe(false);
  expect(s.safeApproach(top, "ascent")).toBe(true);
  gap = true;
  expect(s.safeApproach(top, "ascent")).toBe(false);
  gap = false;
  entities.push({ ...enemy, position: new Vec3(8, 72, 3) });
  expect(s.safeApproach(top, "ascent")).toBe(false);
  entities[1] = { ...enemy, name: "zombie", position: new Vec3(8, 72, 3) };
  expect(s.safeApproach(top, "ascent")).toBe(false);
});

it("filters the rock mass before truncating visible natural stone candidates", () => {
  const site = new Vec3(17, 70, 1);
  let visible = true;
  let top = "grass_block";
  const blockAt = (p: Vec3) => ({
    position: p,
    name: p.y === 71 ? top : p.y < 70 || p.equals(site) ? "stone" : "air",
  });
  const candidates = [
    ...Array.from(
      { length: 330 },
      (_, i) => new Vec3(i % 15, 66, Math.floor(i / 15)),
    ),
    site,
  ];
  const s = new Survey(
    () =>
      ({
        entity: { position: new Vec3(0, 70, 0) },
        blockAt,
        canSeeBlock: () => visible,
        findBlocks: ({
          matching,
          count,
        }: {
          matching: (b: ReturnType<typeof blockAt>) => boolean;
          count: number;
        }) => candidates.filter((p) => matching(blockAt(p))).slice(0, count),
      }) as unknown as Bot,
    "test",
  );
  expect(s.exposedStone()).toEqual([{ x: 17, y: 70, z: 1 }]);
  visible = false;
  expect(s.exposedStone()).toEqual([]);
  visible = true;
  top = "birch_planks";
  expect(s.exposedStone()).toEqual([]);
});

it.each([
  [1, false, 0, true, false],
  [0, true, 0, false, false],
  [0.3, false, 1, true, true],
  [undefined, true, 1, true, true],
  [NaN, false, 0, false, false],
] as const)(
  "reads weather intensity %s despite a stale transition flag %s",
  (rainState, isRaining, thunderState, rain, thunder) => {
    const bot = {
      rainState,
      isRaining,
      thunderState,
      inventory: { items: () => [] },
      game: { dimension: "overworld" },
      time: { day: 5, timeOfDay: 300 },
      entity: { position: new Vec3(0, 64, 0) },
      players: {},
    };
    const survey = new Survey(() => bot as unknown as Bot, "test");
    expect(survey.context().rain).toBe(rain);
    expect(survey.thunderstorm()).toBe(thunder);
  },
);

it("checks a downhill field trip against the shooter's covered section, not the distant elevation", () => {
  const position = new Vec3(0.5, 70, 0.5);
  const shooter = (x: number, y: number) => ({
    name: "skeleton",
    type: "hostile",
    height: 1.95,
    position: new Vec3(x, y, 0.5),
  });
  const entities = [shooter(-11, 65), shooter(-9, 63)];
  let gap = false;
  const survey = new Survey(
    () =>
      ({
        registry: { entitiesByName: {} },
        entity: { position },
        entities,
        world: {
          raycast: (src: Vec3, dir: Vec3, len: number) =>
            gap && Math.abs(src.x + dir.x * len - 4.5) < 0.5 ? null : {},
        },
      }) as unknown as Bot,
    "test",
  );
  const field = new Vec3(47, 64, 0);
  expect(survey.safeApproach(field, "supply")).toBe(true);
  expect(survey.safeApproach(field)).toBe(false);
  expect(survey.safeApproach(new Vec3(14, 60, 0), "supply")).toBe(false);
  gap = true;
  expect(survey.safeApproach(field, "supply")).toBe(false);
  gap = false;
  entities.push(shooter(22, 67));
  expect(survey.safeApproach(field, "supply")).toBe(false);
});
