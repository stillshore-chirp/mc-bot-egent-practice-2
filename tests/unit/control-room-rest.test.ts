import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { it, expect, vi } from "vitest";
import { EveningDeparture } from "../../src/control/provision-evening.js";
import { move } from "../../src/control/planning.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import { roomSchema } from "../../src/control/model.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it("rests in the safer room without a queued job and verifies sleep once per day", async () => {
  const { world, store, agent } = setup();
  const w = {
    ...world,
    context: () => ({
      ...world.context(),
      position: { ...origin, x: 0.5, z: 0.5 },
      tick: 14500,
    }),
    beds: () =>
      [origin, target].map((head) => ({
        head,
        foot: head,
        indoor: head === target,
        occupied: false,
        unsafe: false,
      })),
  };
  const room = new ControlRoom(store, w, agent);
  const pending = room.provision(view, () => false);
  if (!pending) throw Error();
  expect(pending.op).toEqual({ kind: "sleep", position: target });
  await room.supply(
    pending,
    async () => ({ ...view, self: { ...view.self, sleeping: true } }),
    () => true,
  );
  expect(
    new ControlRoom(store, w, agent).provision(view, () => false),
  ).toBeUndefined();
  expect(agent.consult).not.toHaveBeenCalled();
});

it.each(["preview", "selection"] as const)(
  "chooses indoor supplies during a pursuit and releases the same trip afterwards (%s)",
  (stage) => {
    const { world, store, agent } = setup();
    const outside = { ...origin, x: 14 };
    let food = 20;
    const w = {
      ...world,
      context: () => ({ ...world.context(), food }),
      ripeBerries: () => [outside, target],
    };
    const next = (indoors?: (p: Point) => boolean) =>
      new ControlRoom(store, w, agent).provision(
        view,
        () => false,
        stage,
        indoors,
      )?.op;
    expect(next(() => false)).toMatchObject({
      kind: "use",
      target: { position: target },
    });
    expect(next(() => true)).toMatchObject({
      kind: "move_to",
      position: { x: 14.5 },
    });
    expect(next()).toMatchObject({ kind: "move_to", position: { x: 14.5 } });
    food = 8;
    expect(next(() => false)).toMatchObject({
      kind: "move_to",
      position: { x: 14.5 },
    });
  },
);

it("prefers a more distant covered bed and rejects it if threatened", async () => {
  const { world, store, agent, add } = setup();
  await add({ kind: "sleep" });
  const bed = {
    head: { ...origin, x: 1 },
    foot: target,
    occupied: false,
    unsafe: false,
    indoor: false,
  };
  const shelter = {
    ...bed,
    head: { ...origin, x: 8 },
    foot: { ...origin, x: 9 },
    indoor: true,
  };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), tick: 14000 }),
      beds: () => [bed, shelter],
    },
    agent,
  );
  const j = room.ready();
  if (!j) throw Error();
  const run = vi.fn(async () => view);
  await room.run(j, view, run, () => true);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "move_to",
      position: { x: 8.5, y: 70, z: 0.5 },
    }),
    expect.anything(),
    undefined,
  );
  j.next = 0;
  shelter.unsafe = true;
  await room.run(j, view, run, () => true);
  expect(run).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "sleep", position: bed.head }),
    expect.anything(),
    undefined,
  );
});

it("rechecks occupied, hostile and missing beds, refuses unsafe dimensions and requires actual sleep", async () => {
  const { world, store, agent, add } = setup();
  const bed = {
    head: { ...origin, x: 1 },
    foot: target,
    occupied: true,
    unsafe: false,
    indoor: false,
  };
  let beds = [bed];
  await add({ kind: "sleep" });
  const active = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), tick: 14000 }),
      beds: () => beds,
    },
    agent,
  );
  const j = active.ready();
  if (!j) throw Error();
  const dispatch = vi.fn(async () => view);
  await active.run(j, view, dispatch, () => true);
  expect(j.phase).toContain("使用中");
  bed.occupied = false;
  bed.unsafe = true;
  j.next = 0;
  await active.run(j, view, dispatch, () => true);
  expect(j.phase).toContain("就寝");
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(j.status).not.toBe("done");
  expect(j.tries).toBe(1);
  beds = [];
  j.next = 0;
  await active.run(j, view, dispatch, () => true);
  expect(j.status).toBe("waiting");
  expect(j.phase).toContain("96");
  const other = setup();
  const job = other.room;
  const ctx = other.world.context();
  Object.assign(other.world, {
    context: () => ({ ...ctx, dimension: "the_nether", tick: 14000 }),
  });
  await other.add({ kind: "sleep" });
  const n = job.ready();
  if (!n) throw Error();
  await job.run(n, { ...view, dimension: "the_nether" }, dispatch, () => true);
  expect(n.phase).toContain("次元");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("requires solid cover along the whole resupply corridor before discounting a buried skeleton", () => {
  const start = new Vec3(0, 70, 0);
  let gaps = false;
  const map = new Survey(
    () =>
      ({
        entity: { position: start },
        registry: minecraftData("1.21.11"),
        entities: {
          1: {
            name: "skeleton",
            type: "hostile",
            health: 20,
            height: 2,
            position: new Vec3(3, 62, 0),
          },
        },
        world: {
          raycast: (_: Vec3, d: Vec3, range: number) =>
            range > 6 && !(gaps && d.x > 0) ? {} : null,
        },
      }) as unknown as Bot,
    "test",
  );
  const end = { ...origin, x: 15 };
  expect(map.safeApproach(end)).toBe(false);
  expect(map.safeApproach(end, "supply")).toBe(true);
  expect(map.safeApproach({ ...end, y: 65 }, "supply")).toBe(false);
  gaps = true;
  expect(map.safeApproach(end, "supply")).toBe(false);
});

it("keeps safe supply trips available at dusk and sleeps at an available bed at night", () => {
  const { store, world, agent } = setup();
  let tick = 4000,
    position = origin,
    safe = true;
  const head = { ...origin, x: -17 };
  const chest = { ...origin, x: 54 };
  const w = {
    ...world,
    context: () => ({ ...world.context(), tick, position }),
    block: (p: Point) => (key(p) === key(chest) ? "chest" : "air"),
    baseChests: () => [chest],
    safeApproach: () => safe,
    beds: () => [
      { head, foot: head, indoor: true, occupied: false, unsafe: false },
    ],
  };
  const next = () =>
    new ControlRoom(store, w, agent).provision(view, () => false);
  expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 54.5 } });
  for (tick of [10000, 10100, 10800, 12000]) {
    expect(next()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 54.5 },
    });
  }
  position = head;
  expect(next()?.op?.kind).not.toBe("sleep");
  tick = 14000;
  safe = false;
  expect(next()?.op?.kind).toBe("sleep");
  safe = true;
  expect(next()?.op).toEqual({ kind: "sleep", position: head });
});

it("backs off across the whole village after failed sleep and retries on recovery", async () => {
  const { store, world, agent } = setup();
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  try {
    const beds = Array.from({ length: 18 }, (_, i) => {
      const head = { ...origin, x: (i % 3) - 1, z: Math.floor(i / 3) - 1 };
      return { head, foot: head, indoor: true, occupied: false, unsafe: false };
    });
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), tick: 14000 }),
        beds: () => beds,
        safeApproach: () => true,
      },
      agent,
    );
    let attempts = 0;
    for (let i = 0; i < 40; i++) {
      clock.mockReturnValue(start + i * 6000);
      const step = room.provision(view, () => false);
      if (step?.op?.kind === "sleep") {
        attempts++;
        await room.supply(
          step,
          async () => null,
          () => true,
        );
      }
    }
    expect(attempts).toBe(3);
    clock.mockReturnValue(start + 360000);
    const retry = room.provision(view, () => false);
    expect(retry?.op?.kind).toBe("sleep");
    if (retry)
      await room.supply(
        retry,
        async () => ({ ...view, self: { ...view.self, sleeping: true } }),
        () => true,
      );
    expect(roomSchema.parse(store.readRoom()).rested).toBe(1);
  } finally {
    clock.mockRestore();
  }
});

it.each([12541, 14000])(
  "stops rotating distant beds after two failed routes from a repaired hollow at tick %i",
  async (tick) => {
    const { store, world, agent, blocks } = setup();
    const clock = vi.spyOn(Date, "now");
    const start = Date.now();
    let position = { ...origin, x: 0.5, z: 0.5 };
    const beds = Array.from({ length: 18 }, (_, i) => {
      const head = { x: -8, y: origin.y + 2, z: -14 - i };
      return { head, foot: head, indoor: true, occupied: false, unsafe: false };
    });
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), position, tick }),
        beds: () => beds,
        safeApproach: (p) => p.x !== -1,
      },
      agent,
    );
    const set = (x: number, y: number, z: number, b: string) =>
      blocks.set(key({ x, y: origin.y + y, z }), b);
    set(1, 0, 0, "dirt");
    set(1, 0, 1, "dirt");
    set(0, 0, -1, "grass_block");
    set(-1, 0, 0, "dirt");
    set(0, 0, 1, "water");
    set(0, 2, -1, "oak_fence");
    try {
      for (let k = 0; k < 2; k++) {
        clock.mockReturnValue(start + 1000 * k);
        const a = room.provision(view, () => false);
        expect(a?.op).toMatchObject({ kind: "move_to", position: { x: -7.5 } });
        if (!a) throw Error();
        await room.supply(
          a,
          async () => null,
          () => true,
        );
      }
      clock.mockReturnValue(start + 3000);
      const step = room.provision(view, () => false);
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: { x: 1.5, y: origin.y + 1, z: 0.5 },
        range: 0.65,
      });
      if (!step) throw Error();
      await room.supply(
        step,
        async () => null,
        () => true,
      );
      clock.mockReturnValue(start + 5000);
      expect(room.provision(view, () => false)?.op).toMatchObject({
        kind: "move_to",
        position: { x: -0.5, y: origin.y + 1 },
      });
      clock.mockReturnValue(start + 27000);
      const nearby = beds[3];
      if (!nearby) throw Error();
      position = { ...nearby.head, x: -7.5 };
      tick = 14000;
      expect(room.provision(view, () => false)?.op).toMatchObject({
        kind: "sleep",
        position: nearby.head,
      });
    } finally {
      clock.mockRestore();
    }
  },
);

it.each([
  "recent loss",
  "occupied",
  "approach",
  "hostile",
  "thunder",
  "outward step",
])(
  "does not leave the base for a distant free bed at night after %s",
  (reason) => {
    const { store, world, agent } = setup();
    const state = roomSchema.parse(store.readRoom());
    state.landmarks = { home: origin };
    if (reason === "recent loss")
      state.losses = [
        { dimension: "overworld", at: Date.now(), site: origin, failed: false },
      ];
    store.writeRoom(state);
    const bed = (x: number) => ({
      head: { ...origin, x },
      foot: { ...origin, x, z: 1 },
      indoor: true,
      unsafe: false,
      occupied: false,
    });
    const near = bed(1),
      far = bed(reason === "outward step" ? 33 : 61);
    near.unsafe = reason === "hostile";
    near.occupied = reason === "occupied";
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position: { ...origin, x: 13 },
        tick: reason === "thunder" ? 4000 : 19340,
      }),
      beds: () => [far, near],
      thunderstorm: () => reason === "thunder",
      safeApproach: (p: Point) => p.x > 10 || reason !== "approach",
    };
    const next = () =>
      new ControlRoom(store, w, agent).provision(
        view,
        (p) => (reason === "thunder" || reason === "outward step") && p.x < 10,
      );
    expect(next()?.op ?? {}).not.toMatchObject({
      kind: "move_to",
      position: { x: far.head.x + 0.5 },
    });
    near.occupied = near.unsafe = false;
    state.losses = [];
    store.writeRoom(state);
    w.safeApproach = () => true;
    expect(
      new ControlRoom(store, w, agent).provision(view, () => false)?.op,
    ).toMatchObject({ kind: "move_to", position: { x: 1.5 } });
  },
);

it.each([
  [40, true, 1, false],
  [80, true, 1, false],
  [40, false, 1, false],
  [120, true, 1, true],
  [40, true, 0, true],
  [14000, false, 1, true],
] as const)(
  "distinguishes dawn after rest at %i, storm %s, last rest %i",
  (tick, thunder, rested, canSleep) => {
    const { world, store, agent } = setup();
    store.writeRoom(roomSchema.parse({ rested }));
    const w = {
      ...world,
      context: () => ({ ...world.context(), day: 2, tick, rain: thunder }),
      thunderstorm: () => thunder,
      beds: () =>
        [origin, target].map((head) => ({
          head,
          foot: head,
          indoor: true,
          unsafe: false,
          occupied: false,
        })),
    };
    const room = new ControlRoom(store, w, agent);
    expect(room.provision(view, () => false)?.op?.kind === "sleep").toBe(
      canSleep,
    );
  },
);

it("keeps an explicit dawn storm request and a sustained storm on a frozen clock eligible", async () => {
  const { world, store, agent, add } = setup();
  store.writeRoom(roomSchema.parse({ rested: 1 }));
  const w = {
    ...world,
    context: () => ({ ...world.context(), day: 2, tick: 40, rain: true }),
    thunderstorm: () => true,
    beds: () => [
      {
        head: origin,
        foot: origin,
        indoor: true,
        unsafe: false,
        occupied: false,
      },
    ],
  };
  const room = new ControlRoom(store, w, agent);
  const clock = vi.spyOn(Date, "now").mockReturnValue(50000);
  try {
    expect(room.provision(view, () => false)?.op?.kind).not.toBe("sleep");
    clock.mockReturnValue(57000);
    expect(room.provision(view, () => false)?.op?.kind).toBe("sleep");
  } finally {
    clock.mockRestore();
  }
  await add({ kind: "sleep" });
  const explicit = new ControlRoom(store, w, agent);
  const job = explicit.ready();
  if (!job) throw Error("expected owner request");
  const run = vi.fn(async () => view);
  await explicit.run(job, view, run, () => true);
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "sleep" }),
    expect.anything(),
    undefined,
  );
});

it.each([
  "safe",
  "outdoor",
  "unsafe",
  "occupied",
  "unknown",
  "blocked",
  "walk",
  "reappeared",
  "moved",
] as const)(
  "treats past loss and current danger as advisory while rechecking bed use (%s)",
  async (mode) => {
    const { store, world, agent } = setup();
    const state = roomSchema.parse(store.readRoom());
    state.losses = [
      {
        dimension: "overworld",
        at: Date.now() - 60000,
        site: origin,
        failed: false,
      },
    ];
    store.writeRoom(state);
    let x = 0.5;
    const head = { ...origin, x: mode === "walk" ? 3 : 2 };
    const bed = {
      head,
      foot: { ...head, z: 1 },
      indoor: mode !== "outdoor",
      unsafe: mode === "unsafe",
      occupied: mode === "occupied",
    };
    const w = {
      ...world,
      context: () => ({
        ...world.context(),
        position: { ...origin, x, z: 0.5 },
        tick: 15500,
      }),
      beds: () => [bed],
      ...(mode === "unknown" ? {} : { safeApproach: () => mode !== "blocked" }),
    };
    const room = new ControlRoom(store, w, agent);
    const action = room.provision(view, () => true);
    if (mode === "walk") {
      expect(action?.op?.kind).toBe("move_to");
      return;
    }
    if (mode === "occupied") {
      expect(action?.op?.kind).not.toBe("sleep");
      expect(action?.op?.kind).not.toBe("move_to");
      return;
    }
    expect(action?.op).toEqual({ kind: "sleep", position: head });
    if (!action) throw Error();
    if (mode === "reappeared") bed.unsafe = true;
    if (mode === "moved") x = -1;
    const run = vi.fn(async () => ({
      ...view,
      self: { ...view.self, sleeping: true },
    }));
    await room.supply(action, run, () => true);
    expect(run).toHaveBeenCalledTimes(mode === "moved" ? 0 : 1);
    expect(roomSchema.parse(store.readRoom()).losses).toHaveLength(1);
    expect(agent.consult).not.toHaveBeenCalled();
  },
);

it.each([
  "outside",
  "nearby",
  "underground",
  "day",
  "occupied",
  "locked",
  "distant",
] as const)(
  "limits a surface night's detour with an underground relay (%s)",
  (mode) => {
    const { world, store, agent, blocks } = setup();
    const work = { ...origin, y: 52 },
      chest = { ...work, z: 1 },
      table = { ...work, z: -1 };
    blocks.set(key(chest), "chest");
    blocks.set(key(table), "crafting_table");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: origin, bed: target },
        locks: mode === "locked" ? ["use"] : [],
        relay: {
          dimension: "overworld",
          work,
          entry: { ...work, x: 4 },
          chest,
          crafting_table: table,
          placed: ["chest", "crafting_table"],
          visits: 1,
        },
      }),
    );
    const position =
      mode === "underground"
        ? work
        : mode === "nearby"
          ? { ...origin, x: 0.5, z: 0.5 }
          : { ...origin, x: mode === "distant" ? -30 : -15, y: 68 };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          tick: mode === "day" ? 4000 : 14200,
        }),
        beds: () => [
          {
            head: target,
            foot: { ...target, z: 1 },
            indoor: true,
            unsafe: false,
            occupied: mode === "occupied",
          },
        ],
      },
      agent,
    );
    const action = room.provision(view, () => false);
    if (mode === "outside")
      expect(action).toMatchObject({
        bed: target,
        op: { kind: "move_to", position: { x: 2.5, y: 70, z: 0.5 } },
      });
    else if (mode === "nearby")
      expect(action?.op).toEqual({ kind: "sleep", position: target });
    else expect(action && "bed" in action).toBeFalsy();
  },
);

it.each([false, true])(
  "walks home in short stages for sleep after dusk on a surface trip (relay %s)",
  (withRelay) => {
    const { store, world, agent } = setup();
    const work = { ...origin, x: 32, y: 26 };
    const relay = withRelay
      ? {
          dimension: "overworld",
          work,
          entry: { ...work, x: 28 },
          chest: { ...work, z: 1 },
          crafting_table: { ...work, z: -1 },
          placed: ["chest", "crafting_table"],
          visits: 1,
        }
      : undefined;
    const home = origin;
    const head = target;
    const bed = {
      head,
      foot: { ...head, z: 1 },
      indoor: true,
      occupied: false,
      unsafe: false,
    };
    let position = { ...origin, x: 43 };
    let tick = 12000;
    const beds = [bed];
    const w = {
      ...world,
      block: (p: Point) => {
        if (relay && key(p) === key(relay.chest)) return "chest";
        if (relay && key(p) === key(relay.crafting_table))
          return "crafting_table";
        return p.y === position.y - 1 ? "grass_block" : "air";
      },
      context: () => ({ ...world.context(), position, tick }),
      beds: () => beds,
    };
    store.writeRoom(roomSchema.parse({ landmarks: { home }, relay }));
    const room = new ControlRoom(store, w, agent);
    const step = () => room.provision(view, () => false);
    expect(step() ?? {}).not.toMatchObject({ voluntaryRest: true });
    tick = 13000;
    if (relay) {
      const surface = position;
      for (const y of [work.y, work.y + 5, origin.y - 9]) {
        position = { ...surface, y };
        expect(step() ?? {}).not.toMatchObject({ voluntaryRest: true });
      }
      position = surface;
    }
    for (const key of ["occupied", "unsafe"] as const) {
      bed[key] = true;
      expect(step() ?? {}).not.toMatchObject({ voluntaryRest: true });
      bed[key] = false;
    }
    bed.indoor = false;
    expect(step() ?? {}).not.toMatchObject({ voluntaryRest: true });
    bed.indoor = true;
    const nearby = { ...head, x: 42 };
    beds.push({
      ...bed,
      head: nearby,
      foot: { ...nearby, z: 1 },
      indoor: false,
    });
    expect(step()?.op).toEqual({ kind: "sleep", position: nearby });
    beds.pop();
    expect(room.provision(view, (p) => p.x < 30) ?? {}).not.toMatchObject({
      voluntaryRest: true,
    });
    const leg = step();
    expect(leg).toMatchObject({
      bed: head,
      voluntaryRest: true,
      op: { kind: "move_to" },
    });
    if (leg?.op?.kind !== "move_to") throw Error();
    expect(leg.op.position.x).toBeGreaterThanOrEqual(position.x - 24);
    expect(leg.op.position.x).toBeLessThan(position.x - 5);
    position = leg.op.position;
    expect(step()?.op).toMatchObject({ kind: "move_to", position: { x: 2.5 } });
    position = head;
    expect(step()?.op).toEqual({ kind: "sleep", position: head });
  },
);

it("keeps nearby errands and urgent work, but plans a quarry round trip around sleep", () => {
  const { world, state, store, agent } = setup();
  const s = state();
  const from = { ...origin, x: 0.5, z: 0.5 },
    head = { ...origin, z: -3 };
  const c = { ...world.context(), position: from, tick: 11800 };
  const bed = {
    head,
    foot: { ...head, z: -2 },
    indoor: true,
    unsafe: false,
    occupied: false,
  };
  const w = { ...world, beds: () => [bed] };
  const gather = {
    ...move({ ...origin, x: 18 }, "採石"),
    expectedBlock: "stone",
  };
  const plan = new EveningDeparture();
  const choose = (
    a: Parameters<EveningDeparture["choose"]>[0] = gather,
    now = 100,
  ) => plan.choose(a, s, w, c, view, now, () => false);
  const near = {
    ...move({ ...origin, x: 5 }, "近くで採石"),
    expectedBlock: "stone",
  };
  expect(choose(near)).toBe(near);
  expect(choose({ ...gather, expectedBlock: "wheat" })).toMatchObject({
    op: gather.op,
  });
  expect(choose({ ...gather, retreat: true })).toMatchObject({ op: gather.op });
  expect(choose()).toMatchObject({
    bed: head,
    op: { kind: "move_to", position: { z: -2.5 } },
  });
  c.position = { ...from, z: -1.5 };
  c.tick += 25;
  expect(choose(gather, 1300)).toBe("bedside");
  c.tick = 12541;
  expect(choose(gather, 36500)).toBe(gather);
  expect(
    new ControlRoom(store, { ...w, context: () => c }, agent).provision(
      view,
      () => false,
    )?.op,
  ).toEqual({ kind: "sleep", position: head });
  c.tick = 500;
  c.day++;
  expect(choose(gather, 38000)).toBe(gather);
});

it("abandons bedtime preparation if daylight is frozen or the bed becomes unavailable", () => {
  const { world, state } = setup();
  const s = state();
  const c = { ...world.context(), tick: 12200 };
  const bed = {
    head: origin,
    foot: target,
    indoor: true,
    unsafe: false,
    occupied: false,
  };
  const w = { ...world, beds: () => [bed] };
  const gather = {
    ...move({ ...origin, x: 18 }, "採石"),
    expectedBlock: "stone",
  };
  const plan = new EveningDeparture();
  const choose = (now = 0) =>
    plan.choose(gather, s, w, c, view, now, () => false);
  bed.occupied = true;
  expect(choose()).toBe(gather);
  bed.occupied = false;
  bed.unsafe = true;
  expect(choose()).toBe(gather);
  bed.unsafe = false;
  bed.indoor = false;
  expect(choose()).toBe(gather);
  bed.indoor = true;
  s.locks = ["use"];
  expect(choose()).toBe(gather);
  s.locks = [];
  c.food = 6;
  expect(choose()).toBe(gather);
  c.food = 20;
  expect(choose()).toBe("bedside");
  bed.occupied = true;
  expect(choose(2000)).toBe(gather);
  bed.occupied = false;
  expect(choose(5100)).toBe(gather);
  c.tick += 10;
  expect(choose(6000)).toBe(gather);
});

it.each(["within", "outside", "occupied", "missing", "forbidden"])(
  "rechecks reach after an unconfirmed evening walk without claiming sleep (%s)",
  async (mode) => {
    const { store, world, agent, state } = setup();
    const head = { ...origin, x: 1, z: -3 };
    const bed = {
      head,
      foot: { ...head, z: -2 },
      indoor: true,
      occupied: false,
      unsafe: false,
    };
    const c = {
      ...world.context(),
      position: { ...origin, x: 0.5, z: 0.5 },
      tick: 11833,
    };
    const w = {
      ...world,
      context: () => c,
      beds: () => (mode === "missing" && c.tick >= 12541 ? [] : [bed]),
      safeApproach: () => true,
    };
    const s = state();
    const plan = new EveningDeparture();
    const gather = {
      ...move({ ...origin, x: 30 }, "採石"),
      expectedBlock: "stone",
    };
    const approach = plan.choose(gather, s, w, c, view, 0, () => false);
    if (approach === "bedside" || !("bed" in approach)) throw Error();
    if (mode === "forbidden") {
      s.zones.push({
        id: 1,
        dimension: "overworld",
        kind: "noUse",
        a: bed.foot,
        b: bed.foot,
      });
      store.writeRoom(s);
    }
    const room = new ControlRoom(store, w, agent);
    vi.useFakeTimers();
    try {
      room.provision(view, () => false);
      vi.advanceTimersByTime(25000);
      await room.supply(
        approach,
        async () => {
          if (mode !== "outside") c.position = { ...c.position, z: -0.5 };
          c.tick = 12333;
          return null;
        },
        () => true,
      );
      vi.advanceTimersByTime(240);
      expect(room.awaitingBedtime).toBe(mode !== "outside");
      expect(roomSchema.parse(store.readRoom()).rested).not.toBe(c.day);
      if (mode === "occupied") bed.occupied = true;
      c.tick = 12541;
      vi.advanceTimersByTime(10500);
      const next = room.provision(view, () => false);
      if (mode === "within")
        expect(next?.op).toEqual({ kind: "sleep", position: head });
      else expect(next?.op?.kind).not.toBe("sleep");
      if (mode === "outside") expect(next?.op?.kind).not.toBe("move_to");
    } finally {
      vi.useRealTimers();
    }
  },
);

it("uses the interaction centre from either side of a bed after checking storage", () => {
  const { world, state } = setup();
  const head = { ...origin, x: 1, z: -3 };
  const bed = {
    head,
    foot: { ...head, z: -2 },
    indoor: true,
    unsafe: false,
    occupied: false,
  };
  const w = { ...world, beds: () => [bed] };
  const c = {
    ...world.context(),
    tick: 12256,
    position: { ...origin, x: 1.5, z: 1.9 },
  };
  const gather = {
    ...move({ ...origin, x: 30 }, "採石"),
    expectedBlock: "stone",
  };
  const plan = new EveningDeparture();
  const choose = () =>
    plan.choose(gather, state(), w, c, view, 100, () => false);
  expect(choose()).toMatchObject({
    bed: head,
    op: { kind: "move_to", range: 2.4 },
  });
  c.position.z = -7.1;
  expect(choose()).toBe(gather);
});
