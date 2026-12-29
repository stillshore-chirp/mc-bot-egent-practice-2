import { randomUUID } from "node:crypto";
import { it, expect, vi, onTestFinished } from "vitest";
import { recordWork } from "../../src/control/provision-policy.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("keeps working when a high repair has no visible support, then rechecks the route", async () => {
  const { world, store, agent, state } = setup();
  const site = { ...origin, x: 27, y: 73 };
  const repair = {
    position: site,
    item: "glass",
    dimension: "overworld",
    evidence: "blast",
    at: Date.now() - 40000,
  };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { ...origin, x: 24 } },
      repairs: [repair],
    }),
  );
  let glass = 1,
    side = false,
    closed = true,
    loaded = true;
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      stock: {
        glass,
        torch: 8,
        bread: 4,
        stone_sword: 1,
        stone_pickaxe: 1,
      },
    }),
    safeApproach: (p: Point) => key(p) !== key(site),
    block: (p: Point) => {
      if (!loaded && p.x === 29) return null;
      if (p.y < 70) return "stone";
      if (p.x === 27 && !p.z && p.y < 73) return "stone";
      if (side && p.x === 28 && !p.z && p.y === 73) return "stone";
      if (closed && p.x === 16 && p.y === 70) return "obsidian";
      return "air";
    },
    repairFace: (feet: Point) => side && feet.x < 27 && feet.y === 70,
  };
  let room = new ControlRoom(store, w, agent);
  const next = () =>
    room.provision(
      { ...view, perception: { ...view.perception, entities: [], blocks: [] } },
      () => false,
    );
  const detour = "修繕箇所の手前まで移動";
  expect(next()?.phase).not.toBe(detour);
  expect(state().repairs).toEqual([repair]);
  loaded = false;
  expect(next()?.phase).toBe(detour);
  const first = next();
  if (!first || !("repair" in first)) throw Error("missing repair target");
  expect(first.repair).toEqual(repair);
  // The material can disappear after selection or between two waypoints.
  glass = 0;
  const run = vi.fn(async () => null);
  await room.supply(first, run, () => true);
  expect(run).not.toHaveBeenCalled();
  expect(next()?.phase).not.toBe(detour);
  expect(state().repairs).toEqual([repair]);
  glass = 1;
  loaded = true;
  side = true;
  expect(next()?.phase).toBe(detour);
  // The final placement failed with the same supports. Neither a
  // disconnected stance nor an unloaded column should restart the trip.
  const saved = state();
  const op = { kind: "place" as const, position: site, item: "glass" };
  for (let i = 0; i < 2; i++)
    recordWork(saved, w, w.context(), op, false, Date.now());
  store.writeRoom(saved);
  room = new ControlRoom(store, w, agent);
  expect(next()?.phase).not.toBe(detour);
  loaded = false;
  expect(next()?.phase).not.toBe(detour);
  loaded = true;
  closed = false;
  expect(next()?.phase).not.toBe("修繕箇所の脇に足場を確保");
  saved.workMisses = [];
  store.writeRoom(saved);
  room = new ControlRoom(store, w, agent);
  expect(next()?.phase).toBe("修繕箇所の脇に足場を確保");
  side = false;
  expect(next()?.phase).not.toBe(detour);
  expect(state().repairs).toEqual([repair]);
});

it("routes a lower repair from a workshop bed through a controlled exit and down stairs", () => {
  const { world, blocks, store, state, agent } = setup();
  const s = state(),
    home = { ...origin, z: 5 },
    pane = { x: 1, y: 62, z: -12 },
    bed = { x: 1, y: 70, z: 3 };
  s.landmarks = { home, bed };
  s.repairs = [
    {
      position: pane,
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 20000,
    },
  ];
  const put = (x: number, y: number, z: number, n: string) =>
    blocks.set(key({ x, y, z }), n);
  for (let x = -3; x <= 3; x++)
    for (let z = 0; z <= 6; z++) {
      put(x, 69, z, "iron_block");
      if (z === 0 || z === 6 || Math.abs(x) === 3)
        for (const y of [70, 71]) put(x, y, z, "oak_planks");
    }
  blocks.set(key(home), "chest");
  blocks.set(key(bed), "red_bed");
  put(2, 70, 3, "red_bed");
  for (const y of [70, 71]) put(0, y, 0, "iron_door");
  put(-1, 71, -1, "stone_button");
  put(1, 71, 1, "stone_button");
  for (let x = -1; x <= 1; x++) put(x, 69, -1, "oak_planks");
  for (let j = 1; j <= 8; j++) put(0, 69 - j, -1 - j, "oak_stairs");
  for (let z = -10; z >= -13; z--)
    for (let x = -1; x <= 1; x++) put(x, 61, z, "iron_block");
  put(1, 63, -12, "glass");
  let position = { x: 1.5, y: 70.6875, z: 3.5 };
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position,
      stock: {
        glass: 1,
        iron_ingot: 40,
        torch: 8,
        bread: 16,
        stone_pickaxe: 1,
        stone_sword: 1,
      },
    }),
  };
  const plan = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(plan()?.workshopDoor).toMatchObject({ door: origin, cross: false });
  put(0, 65, -5, "air");
  expect(plan()?.workshopDoor).toBeUndefined();
  put(0, 65, -5, "oak_stairs");
  s.locks = ["use"];
  expect(plan()?.workshopDoor).toBeUndefined();
  s.locks = [];
  position = { x: 0.5, y: 70, z: 1.5 };
  expect(plan()?.workshopDoor?.cross).toBe(true);
  const landing = { x: 0, y: 70, z: -1 };
  put(0, 70, -1, "dirt");
  expect(plan()?.workshopDoor).toMatchObject({ cross: true, clearDirt: true });
  s.locks = ["dig"];
  expect(plan()?.workshopDoor).toBeUndefined();
  s.locks = [];
  s.zones.push({
    id: 1,
    kind: "protect",
    a: landing,
    b: landing,
    dimension: "overworld",
  });
  expect(plan()?.workshopDoor).toBeUndefined();
  s.zones = [];
  put(0, 71, -1, "dirt");
  expect(plan()?.workshopDoor).toBeUndefined();
  put(0, 71, -1, "air");
  put(0, 70, -1, "chest");
  expect(plan()?.workshopDoor).toBeUndefined();
  put(0, 70, -1, "air");
  position.z = -0.5;
  const walk = plan();
  if (!walk || !("stance" in walk) || walk.op?.kind !== "move_to")
    throw Error("missing stance");
  expect(walk.op.position.y).toBe(62);
  position = walk.op.position;
  expect(plan()?.op).toMatchObject({
    kind: "place",
    position: pane,
    item: "glass",
  });
});

it("surveys sand beyond a controlled workshop only with a usable exit and a dry destination", () => {
  const { world, blocks, store, state, agent } = setup();
  const s = state();
  const home = { ...origin, z: 5 },
    kiln = { ...home, x: 1 },
    sand = { ...origin, z: -15, y: 69 };
  s.landmarks = { home };
  s.repairs = [
    {
      position: { ...home, x: 2, y: 71 },
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  for (let x = -3; x <= 3; x++)
    for (let z = 0; z <= 6; z++) {
      if (z === 0 || z === 6 || Math.abs(x) === 3)
        for (const y of [70, 71]) blocks.set(key({ x, y, z }), "oak_planks");
    }
  blocks.set(key(home), "chest");
  blocks.set(key(kiln), "furnace");
  blocks.set(key({ ...home, x: 2 }), "oak_planks");
  for (const y of [70, 71]) blocks.set(key({ ...origin, y }), "iron_door");
  const outer = { x: -1, y: 71, z: -1 };
  blocks.set(key(outer), "stone_button");
  blocks.set(key({ x: 1, y: 71, z: 1 }), "stone_button");
  const stock: Record<string, number> = {
    iron_ingot: 40,
    torch: 8,
    bread: 16,
    stone_pickaxe: 1,
    stone_sword: 1,
    birch_planks: 2,
  };
  const position = { x: 0.5, y: 70, z: 3.5 };
  let visible = false;
  const w = {
    ...world,
    context: () => ({ ...world.context(), position, stock }),
    ironSites: () => [kiln],
    visibleFloor: () => visible,
    block: (p: Point) =>
      blocks.get(key(p)) ??
      (p.y < 69 ? "stone" : p.y === 69 && p.z !== -16 ? "grass_block" : "air"),
  };
  const plan = () => {
    store.writeRoom(s);
    const room = new ControlRoom(store, w, agent);
    return room.provision(
      { ...view, self: { ...view.self, eyeHeight: 1.62 } },
      () => false,
    );
  };
  expect(plan()?.workshopDoor).toBeUndefined();
  blocks.set(key(sand), "sand");
  expect(plan()?.workshopDoor).toMatchObject({ door: origin, cross: false });
  blocks.delete(key(outer));
  expect(plan()?.workshopDoor).toBeUndefined();
  blocks.set(key(outer), "stone_button");
  s.locks = ["use"];
  expect(plan()?.workshopDoor).toBeUndefined();
  s.locks = [];
  position.z = 1.5;
  expect(plan()?.workshopDoor?.cross).toBe(true);
  position.z = -0.5;
  expect(plan()?.shore).toBeDefined();
  position.z = -13.5;
  visible = true;
  expect(plan()?.op).toEqual({ kind: "dig", position: sand });
  stock.sand = 1;
  blocks.delete(key(sand));
  expect(plan()?.workshopDoor).toMatchObject({ door: origin, cross: false });
  position.z = -0.5;
  expect(plan()?.workshopDoor?.cross).toBe(true);
  position.z = 3.5;
  expect(plan()?.op?.kind).toBe("open_window");
});

it.each([34, 56, 63])(
  "scouts a connected beach at %i, rechecks the exposed edge beyond kiln range and carries sand back",
  checkSandTrip,
);

async function checkSandTrip(distance: number) {
  const { world, store, agent, operator } = setup();
  const stock: Record<string, number> = {
    torch: 8,
    bread: 4,
    stone_pickaxe: 1,
    stone_sword: 1,
    birch_planks: 2,
  };
  let position = origin,
    visible = false,
    river = true,
    retreat = true,
    intact = true,
    approachBlocked = false,
    filled = false;
  const site = { ...origin, x: -1, y: 73 },
    sand = { ...origin, x: distance, y: 69 };
  const s = roomSchema.parse({});
  s.landmarks = { home: origin };
  s.repairs = [
    {
      position: site,
      item: "glass",
      dimension: "overworld",
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  store.writeRoom(s);
  const w = {
    ...world,
    context: () => ({ ...world.context(), position, stock }),
    safeApproach: (p: Point) =>
      position.x < 30 ||
      !retreat ||
      (key(p) !== key(site) && !(approachBlocked && key(p) === key(sand))),
    visibleFloor: () => visible,
    ironSites: () => (position.x < 30 ? [target] : []),
    block: (p: Point) => {
      if (p.x === site.x && p.z === site.z && p.y < site.y && p.y >= origin.y)
        return "stone";
      if (filled && key(p) === key(site)) return "glass";
      if (key(p) === key(target)) return intact ? "furnace" : "air";
      if (p.y < 69) return "stone";
      if (p.y > 69) return "air";
      if (p.x === 15 && river) return "water";
      if (p.x === distance + 1) return "air";
      return p.x === distance && p.z === 0 ? "sand" : "grass_block";
    },
  };
  const next = (r: ControlRoom) =>
    r.provision(
      {
        ...view,
        self: { ...view.self, eyeHeight: 1.62 },
        perception: { ...view.perception, entities: [], blocks: [] },
      },
      () => false,
    );
  expect(next(new ControlRoom(store, w, agent))?.phase).not.toContain("砂浜");
  river = false;
  const unknown = {
    ...w,
    block: (p: Point) => (p.x === 15 ? null : w.block(p)),
  };
  expect(next(new ControlRoom(store, unknown, agent))?.shore).toBeUndefined();
  const room = new ControlRoom(store, w, agent);
  const walk = next(room);
  if (!walk?.shore || walk.op?.kind !== "move_to") throw Error();
  expect(next(room)?.op).toEqual(walk.op);
  river = true;
  expect(next(room)?.shore).toBeUndefined();
  river = false;
  const stand = walk.shore;
  expect(Math.hypot(stand.x - sand.x, stand.z - sand.z)).toBe(1);
  expect(walk.op.position).toEqual({
    ...stand,
    x: stand.x + 0.5,
    z: stand.z + 0.5,
  });
  await room.supply(
    walk,
    async () => {
      position = stand;
      return view;
    },
    () => true,
  );
  // The repair is three blocks higher and the direct route is blocked.
  // Without glass, neither a new planner nor the arriving one should
  // head for the window. A reservation must also prevent digging.
  const detour = "修繕箇所の手前まで移動";
  expect(next(room)?.phase).not.toBe(detour);
  visible = true;
  expect(next(new ControlRoom(store, w, agent))?.phase).not.toBe(detour);
  // No approach to the sand itself is needed from this adjacent cell.
  approachBlocked = true;
  expect(next(room)?.op?.kind).toBe("dig");
  approachBlocked = false;
  expect(next(room)).toMatchObject({ op: { kind: "dig", position: sand } });

  // A new reservation after the walk takes precedence over the arrival.
  await room.command(
    {
      command: { op: "zone", zone: { kind: "source", a: sand, b: sand } },
      request: randomUUID(),
      dimension: "overworld",
    },
    operator,
  );
  const reserved = roomSchema.parse(store.readRoom()).zones[0];
  if (!reserved) throw Error("missing reservation");
  expect(reserved).toMatchObject({ kind: "source", a: sand, b: sand });
  const blocked = next(room);
  expect(blocked?.phase).not.toBe(detour);
  expect(blocked?.op).not.toEqual({ kind: "dig", position: sand });
  await room.command(
    {
      command: { op: "remove", id: reserved.id },
      request: randomUUID(),
      dimension: "overworld",
    },
    operator,
  );
  expect(next(room)?.op).toEqual({ kind: "dig", position: sand });
  stock.sand = 1;
  retreat = false;
  expect(next(room)).toMatchObject({
    op: { kind: "move_to", position: { ...origin, x: 0.5, z: 0.5 } },
  });
  intact = false;
  expect(next(room)?.phase).not.toContain("かまどに戻る");
  intact = true;
  stock.sand = 0;
  filled = true;
  expect(next(room)?.op?.kind).not.toBe("dig");
}

it("uses a blocked repair's outstanding material count during a real prospect pause", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { world, store, agent } = setup();
    const c = world.context();
    Object.assign(c.stock, {
      stone_pickaxe: 1,
      stone_sword: 1,
      bread: 6,
      torch: 4,
    });
    const w = {
      ...world,
      context: () => c,
      safeApproach: () => true,
      visibleFloor: () => true,
      block: (p: Point) => {
        if (p.x === 8 && (p.z === 5 || p.z === 6) && p.y >= 65 && p.y <= 67)
          return "air";
        if (p.y === 70 && p.x >= 28 && p.x <= 31 && Math.abs(p.z) <= 2)
          return "dirt";
        return p.y < 70 ? "dirt" : "air";
      },
    };
    const repairs = [5, 6].flatMap((z) =>
      [65, 66, 67].map((y) => ({
        position: { x: 8, y, z },
        item: "dirt",
        dimension: c.dimension,
        at: Date.now(),
        evidence: "design",
      })),
    );
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin }, repairs }));
    const room = new ControlRoom(store, w, agent);
    const observation = {
      ...view,
      perception: { ...view.perception, blocks: [], entities: [] },
      self: { ...view.self, eyeHeight: 1.62 },
    };
    const next = () => room.provision(observation, () => false);
    for (let n = 0; n < 4; n++) {
      const a = next();
      if (a?.op?.kind !== "move_to" || !("survey" in a))
        throw Error("missing survey leg");
      await room.supply(
        a,
        async (op) => {
          if (op.kind === "move_to") c.position = op.position;
          return view;
        },
        () => true,
      );
    }
    const preview = room.provision(observation, () => false, "preview");
    const alt = next();
    expect(preview?.op).toEqual(alt?.op);
    expect(alt?.phase).toContain("補修用の土");
    if (!alt) throw Error();
    await room.supply(
      alt,
      async (op) => {
        if (op.kind === "move_to") c.position = { x: 26, y: 70, z: 0 };
        return view;
      },
      () => true,
    );
    const dig = next();
    expect(dig?.op?.kind).toBe("dig");
    if (!dig) throw Error();
    await room.supply(
      dig,
      async () => {
        c.stock.dirt = 6;
        return view;
      },
      () => true,
    );
    const back = next();
    expect(back?.phase).toContain("拠点に戻り");
    if (!back) throw Error();
    await room.supply(
      back,
      async (op) => {
        if (op.kind === "move_to") c.position = op.position;
        return view;
      },
      () => true,
    );
    expect(next()).toBeUndefined();
    vi.advanceTimersByTime(21000);
    const newTrip = next();
    expect(newTrip).toHaveProperty("restartFrom");
    if (!newTrip) throw Error();
    const wounded = vi.fn(async () => view);
    c.health = 13;
    await room.supply(newTrip, wounded, () => true);
    c.health = 20;
    expect(wounded).toHaveBeenCalledOnce();
    c.tick = 16000;
    c.rain = true;
    if (!("restartFrom" in newTrip)) throw Error();
    const execute = vi.fn(async () => view);
    await room.supply(
      { ...newTrip, stairStart: true as const },
      execute,
      () => true,
    );
    expect(execute).toHaveBeenCalledOnce();
    c.rain = false;
    c.tick = 200;

    vi.advanceTimersByTime(181000);
    expect(next()).toHaveProperty("survey");
  } finally {
    vi.useRealTimers();
  }
});

it("tries a new repair stance after successful arrivals that never expose the face", async () => {
  const { world, blocks, agent, store, state } = setup();
  const target = { ...origin, x: 7, y: 69 };
  const s = state();
  s.landmarks = { home: origin };
  s.repairs = [
    {
      dimension: "overworld",
      position: target,
      item: "dirt",
      at: Date.now(),
      evidence: "design",
    },
  ];
  store.writeRoom(s);
  for (let x = -2; x <= 11; x++)
    for (let z = -4; z <= 4; z++)
      blocks.set(key({ x, y: 69, z }), "grass_block");
  blocks.set(key(target), "air");
  blocks.set(key({ ...target, y: 68 }), "dirt");
  let position = origin;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), position, stock: { dirt: 2 } }),
      safeApproach: () => true,
      // A centre ray can succeed even when a walk stops 0.2 blocks short.
      repairFace: (feet: Point) =>
        (feet.x === 6.5 && feet.z === 0.5) ||
        (feet.x === 7.5 && feet.z === 1.5) ||
        (Math.floor(feet.x) === 8 && feet.z === -0.5),
    },
    agent,
  );
  const visited = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const a = room.provision(view, () => false);
    if (a?.op?.kind === "place") {
      expect(a.op.position).toEqual(target);
      expect(visited.size).toBe(3);
      return;
    }
    if (!a || a.op?.kind !== "move_to") throw Error("missing approach");
    const dest = a.op.position;
    expect(visited.has(key(dest))).toBe(false);
    visited.add(key(dest));
    await room.supply(
      a,
      async () => {
        position = { ...dest, x: dest.x - 0.2 };
        return {
          ...view,
          self: {
            ...view.self,
            position: { ...view.self.position, ...position },
          },
        };
      },
      () => true,
    );
    expect(state().repairs).toHaveLength(1);
  }
  throw Error("did not reach placement");
});

it("remembers a contested repair approach after retreat and resumes it when clear", () => {
  const { store, world, agent, blocks, state } = setup();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  onTestFinished(() => {
    clock.mockRestore();
  });
  const site = { ...origin, x: 13 };
  const s = state();
  s.landmarks = { home: origin };
  s.losses = [
    {
      dimension: "overworld",
      site,
      at: Date.now() - 30000,
      failed: false,
      carried: ["iron_sword"],
    },
  ];
  for (let x = -23; x <= 20; x++)
    for (let z = -5; z <= 5; z++)
      blocks.set(key({ x, y: 69, z }), "grass_block");
  for (const x of [14, -18]) {
    const position = { ...origin, x, y: 69 };
    blocks.set(key(position), "air");
    blocks.set(key({ ...position, y: 68 }), "dirt");
    s.repairs.push({
      dimension: "overworld",
      position,
      item: "dirt",
      evidence: "design",
      at: Date.now(),
    });
  }
  store.writeRoom(s);
  let position = site;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        position,
        health: 13,
        food: 15,
        stock: { iron_sword: 1, dirt: 21 },
      }),
      safeApproach: () => true,
    },
    agent,
  );
  const plan = (danger: boolean, preview = false) =>
    room.provision(
      {
        ...view,
        self: { ...view.self, position, health: 13 },
        perception: {
          ...view.perception,
          nearbyHostiles: {
            entities: danger
              ? [
                  {
                    health: 20,
                    distance: 4,
                    position: { ...site, x: 17, dimension: "overworld" },
                  },
                ]
              : [],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
      preview ? "preview" : "selection",
    );
  expect(plan(true, true)?.retreat).toBe(true);
  position = origin;
  expect(plan(false)).toMatchObject({ repair: { position: { x: 14 } } });
  position = site;
  expect(plan(true)?.retreat).toBe(true);
  position = origin;
  clock.mockReturnValue(Date.now() + 9000);
  expect(plan(false)).toMatchObject({ repair: { position: { x: -18 } } });
  expect(state().repairs).toHaveLength(2);
  clock.mockReturnValue(Date.now() + 30000);
  expect(plan(false)).toMatchObject({ repair: { position: { x: 14 } } });
});

it.each([
  [4, 3, 3],
  [2, 3, 2],
  [4, 1, 1],
])(
  "batches distinct repair sites with %i cobble and %i planks",
  (cobblestone, planks, count) => {
    const { world, store, blocks, agent, state } = setup();
    const stock = {
      cobblestone,
      birch_planks: planks,
      stone_pickaxe: 1,
      torch: 8,
      bread: 4,
      stone_sword: 1,
    };
    blocks.set(key(target), "furnace");
    const s = state();
    s.landmarks = { home: origin };
    const denied = { ...origin, x: -4 };
    s.zones = [
      { id: 1, kind: "deny", dimension: "overworld", a: denied, b: denied },
    ];
    s.repairs = [-1, -1, -2, -3, -4, -5].map((x) => {
      blocks.set(key({ x, y: 69, z: 0 }), "stone");
      return {
        position: { ...origin, x },
        item: "stone",
        dimension: "overworld",
        evidence: "design" as const,
        at: Date.now() - 25000,
      };
    });
    blocks.set(key({ ...origin, x: -5 }), "dirt");
    store.writeRoom(s);
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock }),
      safeApproach: () => true,
      ironSites: () => [target],
    };
    const room = new ControlRoom(store, w, agent);
    const plan = room.provision(view, () => false);
    expect(plan).toMatchObject({
      input: {
        ore: "cobblestone",
        count,
        fuel: "birch_planks",
        units: Math.ceil(count / 1.5),
      },
    });
  },
);
