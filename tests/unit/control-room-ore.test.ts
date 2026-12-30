import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { Survey } from "../../src/minecraft/survey.js";
import { it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type { PlayerBodyObservation } from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import { step as missionStep } from "../../src/control/planning.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

it.each([
  { x: 5, y: 0, safe: true, pickup: true },
  { x: 17, y: -6, safe: true, pickup: false },
  { x: 12, y: 0, safe: true, pickup: false },
  { x: 3, y: -3, safe: true, pickup: false },
  { x: 4, y: 0, safe: false, pickup: true },
])(
  "keeps mining unless a spare stick is on a short detour ($x, $y, $safe)",
  ({ x, y, safe, pickup }) => {
    const { store, world, agent } = setup();
    const stock = {
      iron_pickaxe: 1,
      iron_sword: 1,
      bread: 4,
      raw_iron: 1,
      torch: 5,
    };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock }),
        block: (p) => (key(p) === key(target) ? "iron_ore" : "air"),
        ironSites: () => [target],
        safeApproach: (p) => key(p) === key(target) || safe,
      },
      agent,
    );
    const position = { ...origin, x, y: origin.y + y, dimension: "overworld" };
    const observed = {
      ...view,
      self: { ...view.self, equipment: { hand: { name: "iron_pickaxe" } } },
      perception: {
        ...view.perception,
        entities: [],
        blocks: [],
        nearbyDroppedItems: {
          entities: [
            {
              id: 17,
              position,
              distance: Math.hypot(x, y),
              droppedItem: { name: "stick", count: 2 },
            },
          ],
        },
      },
    } as unknown as PlayerBodyObservation;
    expect(room.provision(observed, () => false)?.op).toMatchObject(
      pickup
        ? { kind: "collect_item", entityId: 17 }
        : { kind: "dig", position: target },
    );
  },
);

it("keeps carried ore on the way to the furnace after a failed pickup expires", async () => {
  const { store, world, agent } = setup();
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  const stock = {
    bread: 4,
    torch: 8,
    iron_pickaxe: 1,
    iron_sword: 1,
    stone_axe: 1,
    stick: 6,
    oak_planks: 4,
    raw_iron: 24,
    shield: 1,
  };
  let position = { ...origin, x: 12, y: origin.y - 10 };
  let safe = true;
  let health = 20;
  const protectedDrop = { ...origin, x: 4 };
  store.writeRoom(
    roomSchema.parse({
      landmarks: { home: { ...origin, x: 16 } },
      zones: [
        {
          id: 1,
          dimension: "overworld",
          kind: "protect",
          a: protectedDrop,
          b: protectedDrop,
        },
      ],
    }),
  );
  const distantChest = { ...origin, y: origin.y - 70 };
  let discovered = false;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position, health }),
      ironSites: () => [target],
      baseChests: () => (discovered ? [distantChest] : []),
      block: (p) =>
        key(p) === key(distantChest)
          ? "chest"
          : key(p) === key(target)
            ? "furnace"
            : "air",
      safeApproach: (p) => key(p) === key(target) || safe,
    },
    agent,
  );
  const below = { ...position, x: 13 };
  const next = (...points: Point[]) =>
    room.provision(
      {
        ...view,
        self: { ...view.self, equipment: { "off-hand": { name: "shield" } } },
        perception: {
          ...view.perception,
          entities: [],
          blocks: [],
          nearbyDroppedItems: {
            entities: points.map((p) => ({
              id: p === below ? 17 : 18,
              position: { ...p, dimension: "overworld" },
              distance: Math.hypot(p.x - position.x, p.y - position.y),
              droppedItem: { name: "raw_iron", count: 1 },
            })),
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  try {
    const missed = next(below);
    expect(missed?.op).toEqual({ kind: "collect_item", entityId: 17 });
    if (!missed) throw Error();
    await room.supply(
      missed,
      async () => null,
      () => true,
    );
    clock.mockReturnValue(start + 10000);
    expect(next(below)?.op?.kind).not.toBe("collect_item");
    await room.supply(
      {
        survey: origin,
        via: true,
        returning: true,
        phase: "製錬の帰路",
        op: { kind: "move_to", position: origin, range: 1.5 },
      },
      async () => {
        position = origin;
        return view;
      },
      () => true,
    );
    discovered = true;
    clock.mockReturnValue(start + 73000);
    expect(next(below)?.op?.kind).toBe("open_window");
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({
        detail: "階下の原料・拾得失敗後の逆行を回避",
        blocked: true,
      }),
    );
    const near = { ...origin, x: 3 };
    expect(next(below, near)?.op).toEqual({
      kind: "collect_item",
      entityId: 18,
    });
    safe = false;
    expect(next(near)?.op?.kind).toBe("collect_item");
    safe = true;
    expect(next(protectedDrop)?.op?.kind).toBe("open_window");
    health = 9;
    expect(next(near)?.op).toMatchObject({
      kind: "move_to",
      position: { x: 16.5 },
    });
    health = 20;
    // Once out of sight the old miss is no longer evidence. The return
    // itself still rules out descending to a newly observed item.
    expect(next(below)?.op?.kind).toBe("open_window");
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({ detail: "階下の原料・携行分の持ち帰りを優先" }),
    );
    stock.raw_iron = 2;
    expect(next(below)?.op?.kind).not.toBe("collect_item");
    expect(room.decisions[0]?.checks).toContainEqual(
      expect.objectContaining({ detail: "階下の原料・携行分の持ち帰りを優先" }),
    );
    stock.raw_iron = 0;
    clock.mockReturnValue(start + 80000);
    expect(next(below)?.op).toMatchObject({
      kind: "move_to",
      position: { y: distantChest.y },
    });
    discovered = false;
    clock.mockReturnValue(start + 110000);
    expect(next(below)?.op).toEqual({ kind: "collect_item", entityId: 17 });
  } finally {
    clock.mockRestore();
  }
});

it.each(["iron_ore", "deepslate_iron_ore"])(
  "requires visible %s within a supply mission's source on every observation",
  async (item) => {
    const { world, send, blocks, add, state } = setup();
    const hidden = { ...origin, x: 4 },
      visible = { ...origin, x: 7 },
      outside = { ...origin, x: 9 };
    for (const p of [hidden, visible, outside]) blocks.set(key(p), item);
    await send({ op: "zone", zone: { kind: "source", a: hidden, b: visible } });
    await add({ kind: "supply", item, count: 1 });
    const s = state(),
      job = s.jobs[0];
    if (!job) throw Error();
    const context = world.context();
    const read = vi.fn(world.block);
    const check = (sites: Point[]) =>
      missionStep(
        s,
        job,
        view,
        { ...world, block: read, ironSites: () => sites },
        context,
      );
    expect(missionStep(s, job, view, world, context).op).toBeUndefined();
    expect(check([outside]).op).toBeUndefined();
    expect(check([outside, visible]).op).toMatchObject({
      kind: "move_to",
      position: { ...visible, x: 7.5, z: 0.5 },
    });
    context.position = { ...visible, x: 6 };
    expect(check([]).op).toBeUndefined();
    expect(check([visible]).op).toEqual({ kind: "dig", position: visible });
    s.zones.push({
      kind: "protect",
      dimension: context.dimension,
      id: 101,
      a: visible,
      b: visible,
    });
    expect(check([visible]).op).toBeUndefined();
    expect(read).not.toHaveBeenCalledWith(hidden);
    s.zones.push({
      kind: "supply",
      dimension: context.dimension,
      id: 102,
      a: origin,
      b: origin,
    });
    blocks.set(key(origin), "chest");
    context.position = origin;
    expect(check([visible]).op?.kind).toBe("open_window");
    Object.assign(context.stock, { [item]: 1 });
    expect(check([visible]).done).toBe(true);
  },
);

it("filters by requested material, source and protection before limiting visible ore", async () => {
  const { world, send, add, state, blocks } = setup();
  const ores = Array.from({ length: 73 }, (_, i) => ({
    position: new Vec3(1 + (i % 9), 70, Math.floor(i / 9)),
    name: i >= 48 && i < 72 ? "deepslate_iron_ore" : "iron_ore",
  }));
  const bot = {
    canSeeBlock: () => true,
    findBlocks: ({
      matching,
      count,
    }: {
      matching: (block: (typeof ores)[number]) => boolean;
      count: number;
    }) =>
      ores
        .filter(matching)
        .slice(0, count)
        .map((b) => b.position),
  } as unknown as Bot;
  for (const b of ores) blocks.set(key(b.position), b.name);
  const survey = new Survey(() => bot, "test");
  expect(survey.ironSites()).toHaveLength(12);
  const a = { x: 1, y: 70, z: 2 },
    b = { x: 9, y: 70, z: 8 };
  await send({ op: "zone", zone: { kind: "source", a, b } });
  await add({ kind: "supply", item: "iron_ore", count: 1 });
  const s = state(),
    job = s.jobs[0];
  if (!job) throw Error();
  s.zones.push({
    kind: "protect",
    dimension: "overworld",
    id: 103,
    a,
    b: { ...b, z: 5 },
  });
  const result = missionStep(
    s,
    job,
    view,
    { ...world, ironSites: survey.ironSites.bind(survey) },
    world.context(),
  );
  expect(result.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 8.5 },
  });
});

it.each(["progress", "obscured", "stationary", "no path"])(
  "changes route after a failed ore climb without cycling adjacent targets (%s)",
  async (scenario) => {
    const stairs = scenario !== "no path";
    const { store, world, agent, blocks } = setup();
    const p = { ...origin, x: 42, y: 81 },
      q = { ...p, z: 1 };
    for (const ore of [p, q]) blocks.set(key(ore), "iron_ore");
    if (stairs)
      for (let x = 0; x <= 12; x++)
        blocks.set(key({ x, y: 69 + Math.floor(x / 3), z: 0 }), "stone");
    const stock = { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 };
    let position = origin;
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock, position }) },
      agent,
    );
    const plan = (visible = [p, q]) =>
      room.provision(
        {
          ...view,
          self: {
            ...view.self,
            inventory: [{ name: "stone_pickaxe", slot: 12, durability: 50 }],
            equipment: { hand: { name: "stone_pickaxe", durability: 50 } },
          },
          perception: {
            ...view.perception,
            blocks: visible.map((position) => ({
              name: "iron_ore",
              position: { ...position, dimension: "overworld" },
              distance: 44,
            })),
          },
        } as unknown as PlayerBodyObservation,
        () => false,
      );
    const first = plan();
    if (first?.op?.kind !== "move_to") throw Error();
    expect(first.op.position.x).toBe(42.5);
    await room.supply(
      first,
      async () => null,
      () => true,
    );
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    try {
      const next = plan();
      if (stairs) {
        expect(next).toMatchObject({
          veinTarget: p,
          expectedBlock: "iron_ore",
        });
        expect(next?.op).toMatchObject({
          kind: "move_to",
          position: { x: 10.5, y: 73, z: 0.5 },
        });
        if (next?.op?.kind !== "move_to") throw Error();
        const foothold = next.op.position;
        await room.supply(
          next,
          async () => {
            if (scenario !== "stationary") position = foothold;
            return view;
          },
          () => true,
        );
        const retry = plan(scenario === "obscured" ? [] : [p]);
        if (scenario === "progress") expect(retry?.op).toEqual(first.op);
        else expect(retry?.op).not.toEqual(first.op);
      } else if (next?.op?.kind === "move_to")
        expect(next.op.position.x).not.toBe(42.5);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each([true, false])(
  "looks back once after an ore approach and requires a fresh sighting (visible %s)",
  async (visible) => {
    const { store, world, agent, blocks } = setup();
    const p = { ...origin, x: 6 };
    blocks.set(key(p), "coal_ore");
    let position = origin;
    const stock = { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), position, stock }) },
      agent,
    );
    const observation = (seen: boolean) =>
      ({
        ...view,
        self: {
          ...view.self,
          inventory: [{ name: "stone_pickaxe", slot: 12, durability: 50 }],
          equipment: { hand: { name: "stone_pickaxe", durability: 50 } },
        },
        perception: {
          ...view.perception,
          blocks: seen
            ? [
                {
                  name: "coal_ore",
                  position: { ...p, dimension: "overworld" },
                  distance: p.x - position.x,
                },
              ]
            : [],
        },
      }) as unknown as PlayerBodyObservation;
    const plan = (seen: boolean) =>
      room.provision(observation(seen), () => false);
    const walk = plan(true);
    if (walk?.op?.kind !== "move_to") throw Error("expected ore approach");
    await room.supply(
      walk,
      async () => {
        position = { ...origin, x: 4 };
        return observation(false);
      },
      () => true,
    );
    const look = plan(false);
    expect(room.decisions[0]?.ores).toEqual({});
    expect(look?.op).toEqual({
      kind: "look",
      target: { x: 6.5, y: 70.5, z: 0.5 },
    });
    if (!look) throw Error();
    await room.supply(
      look,
      async () => observation(visible),
      () => true,
    );
    const next = plan(visible);
    expect(next?.op?.kind).not.toBe("look");
    if (visible) expect(next?.op).toEqual({ kind: "dig", position: p });
    else expect(next?.op).not.toEqual({ kind: "dig", position: p });
  },
);

it.each(["visible", "hidden", "gone", "tool", "preview"])(
  "remembers a vein seen during pickup for one local look (%s)",
  async (mode) => {
    const { store, world, agent, blocks } = setup();
    const p = { ...origin, x: 2 };
    blocks.set(key(p), "gold_ore");
    const stock = {
      stone_pickaxe: 1,
      iron_pickaxe: mode === "tool" ? 0 : 1,
      bread: 4,
      torch: 16,
      iron_sword: 1,
    };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const observe = (seen: boolean, pickup = false) => {
      const hand = {
        name: stock.iron_pickaxe ? "iron_pickaxe" : "stone_pickaxe",
        slot: 12,
        durability: 50,
      };
      return {
        ...view,
        self: { ...view.self, inventory: [hand], equipment: { hand } },
        perception: {
          ...view.perception,
          blocks: seen
            ? [
                {
                  name: "gold_ore",
                  position: { ...p, dimension: "overworld" },
                  distance: 2,
                },
              ]
            : [],
          nearbyDroppedItems: {
            entities: pickup
              ? [
                  {
                    id: 17,
                    position: { ...origin, dimension: "overworld" },
                    distance: 1,
                    droppedItem: { name: "raw_copper", count: 1 },
                  },
                ]
              : [],
          },
        },
      } as unknown as PlayerBodyObservation;
    };
    const pickup = room.provision(
      observe(true, true),
      () => false,
      mode === "preview" ? "preview" : "selection",
    );
    expect(pickup?.op?.kind).toBe("collect_item");
    if (!pickup) throw Error();
    if (mode !== "preview")
      await room.supply(
        pickup,
        async () => observe(false),
        () => true,
      );
    const plan = (seen = false) => room.provision(observe(seen), () => false);
    if (mode === "gone") blocks.set(key(p), "stone");
    if (mode === "tool") {
      expect(plan()?.op?.kind).not.toBe("look");
      stock.iron_pickaxe = 1;
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 65000);
      onTestFinished(() => {
        clock.mockRestore();
      });
    }
    const look = plan();
    if (mode === "gone" || mode === "preview") {
      expect(look?.op?.kind).not.toBe("look");
      return;
    }
    expect(look?.op).toEqual({
      kind: "look",
      target: { x: 2.5, y: 70.5, z: 0.5 },
    });
    if (!look) throw Error();
    await room.supply(
      look,
      async () => observe(mode !== "hidden"),
      () => true,
    );
    const next = plan(mode !== "hidden");
    expect(next?.op?.kind).not.toBe("look");
    if (mode !== "hidden")
      expect(next?.op).toEqual({ kind: "dig", position: p });
    else expect(next?.op).not.toEqual({ kind: "dig", position: p });
  },
);

it.each([
  [34, "coal_ore", "none", 0, "plain", true],
  [35, "coal_ore", "none", 0, "plain", false],
  [35, "coal_ore", "coal", 63, "plain", true],
  [35, "coal_ore", "coal", 64, "plain", false],
  [35, "coal_ore", "raw_iron", 63, "plain", true],
  [35, "coal_ore", "raw_iron", 64, "plain", false],
  [35, "coal_ore", "coal", 63, "fortune", false],
  [35, "coal_ore", "coal_ore", 63, "silk_touch", true],
  [35, "deepslate_copper_ore", "raw_copper", 59, "plain", true],
  [35, "deepslate_copper_ore", "raw_copper", 60, "plain", false],
  [36, "coal_ore", "coal", 63, "plain", false],
  [36, "coal_ore", "coal", 63, "both", true],
  [36, "coal_ore", "coal", 64, "both", false],
  [35, "coal", "none", 0, "drop", false],
  [35, "coal", "coal", 63, "drop", true],
  [35, "coal", "coal", 63, "pair", false],
  [34, "coal_ore", "none", 0, "iron", false],
] as const)(
  "reserves iron capacity with %i slots used: %s and %s x%i (%s)",
  (used, name, item, count, mode, ok) => {
    const { store, world, agent, blocks } = setup();
    const pick = {
      name: "stone_pickaxe",
      slot: 9,
      count: 1,
      durability: 50,
      enchantments:
        mode === "fortune" || mode === "silk_touch"
          ? [{ name: mode, level: 1 }]
          : [],
    };
    const extras = [
      ...(count ? [{ name: item, count }] : []),
      ...(mode === "both" ? [{ name: "raw_iron", count: 12 }] : []),
    ];
    const carried = [
      pick,
      ...[
        ...extras,
        ...Array.from({ length: used - extras.length - 1 }, () => ({
          name: "saddle",
          count: 1,
        })),
      ].map((i, j) => ({ ...i, slot: j + 10 })),
    ];
    const stock = {
      stone_pickaxe: 1,
      bread: 4,
      torch: 16,
      iron_sword: 1,
      ...Object.fromEntries(extras.map((i) => [i.name, i.count])),
    };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const loose = mode === "drop" || mode === "pair";
    const ore = (name: string, p: Point) => {
      blocks.set(key(p), name);
      return { name, position: { ...p, dimension: "overworld" }, distance: 2 };
    };
    const iron = { ...target, z: 1 };
    const step = room.provision(
      {
        ...view,
        self: { ...view.self, inventory: carried, equipment: { hand: pick } },
        perception: {
          ...view.perception,
          blocks: loose
            ? []
            : [
                ore(name, target),
                ...(mode === "iron" ? [ore("iron_ore", iron)] : []),
              ],
          nearbyDroppedItems: {
            entities: loose
              ? [
                  {
                    id: 41,
                    distance: 2,
                    position: { ...target, dimension: "overworld" },
                    droppedItem: { name, count: mode === "pair" ? 2 : 1 },
                  },
                ]
              : [],
          },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    const action = loose
      ? { kind: "collect_item", entityId: 41 }
      : { kind: "dig", position: target };
    if (ok) expect(step?.op).toEqual(action);
    else expect(step?.op).not.toEqual(action);
    if (mode === "iron")
      expect(step?.op).toEqual({ kind: "dig", position: iron });
    if (!ok && !loose && mode !== "iron" && used < 36)
      expect(room.decisions[0]?.ores).toEqual({
        [name]: { seen: 1, capacity: 1 },
      });
  },
);

it("counts the unexamined ore tail without probing it or recording positions", () => {
  const { store, world, agent, blocks } = setup();
  const tail = { ...target, x: 37 };
  blocks.set(key(target), "coal_ore");
  const stock = { stone_pickaxe: 1, bread: 4, torch: 16, iron_sword: 1 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock }),
      block: (p) => {
        expect(p).not.toEqual(tail);
        return world.block(p);
      },
    },
    agent,
  );
  const pick = { name: "stone_pickaxe", durability: 50, slot: 12 };
  const step = room.provision(
    {
      ...view,
      self: { ...view.self, inventory: [pick], equipment: { hand: pick } },
      perception: {
        ...view.perception,
        blocks: [
          {
            name: "coal_ore",
            position: { ...target, dimension: "overworld" },
            distance: 2,
          },
          {
            name: "coal_ore",
            position: { ...tail, dimension: "overworld" },
            distance: 37,
          },
          {
            name: "iron_ore",
            position: { ...tail, dimension: "other" },
            distance: 37,
          },
        ],
      },
    } as unknown as PlayerBodyObservation,
    () => false,
  );
  expect(step?.op).toEqual({ kind: "dig", position: target });
  expect(room.decisions[0]?.ores).toEqual({
    coal_ore: { seen: 2, selected: 1 },
  });
});

it.each([
  ["coal_ore", "stone_pickaxe", true, 30],
  ["coal_ore", "stone_pickaxe", false, 3],
  ["diamond_ore", "stone_pickaxe", false, 30],
  ["coal_ore", "wooden_pickaxe", true, undefined],
  ["deepslate_copper_ore", "stone_pickaxe", true, undefined],
  ["diamond_ore", "stone_pickaxe", false, undefined],
  ["diamond_ore", "iron_pickaxe", true, undefined],
  ["ancient_debris", "iron_pickaxe", false, undefined],
  ["nether_quartz_ore", "golden_pickaxe", true, undefined],
] as const)(
  "harvests visible %s only with a suitable %s (expected %s, repair distance %s)",
  (name, pick, ok, repairDistance) => {
    const { store, world, agent, blocks } = setup();
    blocks.set(key(target), name);
    if (repairDistance) {
      const position = { ...origin, x: repairDistance };
      blocks.set(key({ ...position, y: 69 }), "stone");
      store.writeRoom(
        roomSchema.parse({
          landmarks: { home: origin },
          repairs: [
            {
              position,
              item: "stone",
              dimension: "overworld",
              at: Date.now() - 15000,
              evidence: "design",
            },
          ],
        }),
      );
    }
    const stock = { [pick]: 1, bread: 4, torch: 16, iron_sword: 1 };
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const step = (held: boolean) =>
      room.provision(
        {
          ...view,
          self: {
            ...view.self,
            inventory: [{ name: pick, slot: 12, durability: 1 }],
            equipment: {
              hand: held ? { name: pick, durability: 1 } : undefined,
            },
          },
          perception: {
            ...view.perception,
            blocks: [
              {
                name,
                position: { ...target, dimension: "overworld" },
                distance: 2,
              },
            ],
          },
        } as unknown as PlayerBodyObservation,
        () => false,
      );
    if (ok) {
      expect(step(false)?.op).toMatchObject({ kind: "equip", item: pick });
      expect(step(true)?.op).toEqual({ kind: "dig", position: target });
      blocks.set(key(target), "air");
    }
    expect(step(true)?.op).not.toEqual({ kind: "dig", position: target });
    expect(room.decisions[0]?.ores).toEqual({
      [name]: {
        seen: 1,
        ...(ok ? { changed: 1 } : repairDistance === 3 ? {} : { tool: 1 }),
      },
    });
    if (repairDistance === 3) expect(room.decisions[0]?.orePass).toBe("repair");
  },
);

it.each([
  "absent",
  "remote",
  "other dimension",
  "local",
  "protected",
  "wrong tool",
])(
  "only gives a local repair priority over a visible diamond approach (%s)",
  (mode) => {
    const { store, world, agent, blocks } = setup();
    const ore = { ...origin, x: 6 };
    const position = {
      ...origin,
      z: mode === "local" || mode === "other dimension" ? 3 : 30,
    };
    const pick = mode === "wrong tool" ? "stone_pickaxe" : "iron_pickaxe";
    const stock = { [pick]: 1, bread: 4, torch: 16, iron_sword: 1 };
    blocks.set(key(ore), "diamond_ore");
    blocks.set(key({ ...position, y: 69 }), "stone");
    store.writeRoom(
      roomSchema.parse({
        landmarks: { home: origin },
        repairs:
          mode === "absent"
            ? []
            : [
                {
                  position,
                  item: "stone",
                  dimension:
                    mode === "other dimension" ? "the_nether" : "overworld",
                  at: Date.now() - 15000,
                  evidence: "design",
                },
              ],
        zones:
          mode === "protected"
            ? [
                {
                  id: 1,
                  dimension: "overworld",
                  kind: "protect",
                  a: ore,
                  b: ore,
                },
              ]
            : [],
      }),
    );
    const room = new ControlRoom(
      store,
      { ...world, context: () => ({ ...world.context(), stock }) },
      agent,
    );
    const step = room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: [{ name: pick, slot: 12, durability: 10 }],
          equipment: { hand: { name: pick, durability: 10 } },
        },
        perception: {
          ...view.perception,
          blocks: [
            {
              name: "diamond_ore",
              position: { ...ore, dimension: "overworld" },
              distance: 6,
            },
          ],
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
    if (mode === "local" || mode === "protected" || mode === "wrong tool") {
      expect(step?.oreSight).toBeUndefined();
      if (mode === "local") expect(room.decisions[0]?.orePass).toBe("repair");
      else
        expect(room.decisions[0]?.ores.diamond_ore).toMatchObject(
          mode === "protected" ? { protected: 1 } : { tool: 1 },
        );
      return;
    }
    expect(step).toMatchObject({
      oreSight: "camera",
      expectedBlock: "diamond_ore",
      op: { kind: "move_to", position: { x: 6.5, y: 70, z: 0.5 } },
    });
  },
);

it.each([
  "occluded",
  "hot floor",
  "visible",
  "gone",
  "no clear stand",
  "still hidden",
  "dig",
  "move_to",
])(
  "rechecks surveyed iron from a clear stand after a successful approach (%s)",
  async (mode) => {
    const { store, world, agent, blocks, operator } = setup();
    const ore = { ...origin, x: 8 };
    blocks.set(key(ore), "iron_ore");
    // The approach ends two blocks west of the ore. A two-high pillar
    // blocks that view, but the ledge bends around its south side.
    for (let z = 0; z <= 10; z++) blocks.set(key({ x: 6, y: 69, z }), "stone");
    for (const x of [7, 8]) blocks.set(key({ x, y: 69, z: 2 }), "stone");
    blocks.set(key({ x: 8, y: 69, z: 1 }), "stone");
    if (mode === "hot floor") {
      blocks.set(key({ x: 6, y: 69, z: -1 }), "stone");
      blocks.set(key({ x: 7, y: 69, z: -1 }), "magma_block");
    }
    if (mode !== "visible")
      for (const y of [70, 71]) blocks.set(key({ x: 7, y, z: 0 }), "stone");
    let position = { x: 6.5, y: 70, z: 10.5 };
    const oreVisibleFrom = (stand: Point, target: Point) =>
      mode !== "no clear stand" &&
      key(target) === key(ore) &&
      stand.y === 70 &&
      ((mode === "hot floor" && stand.x === 7 && stand.z === -1) ||
        (stand.x === 7 && stand.z === 2) ||
        (stand.x === 8 && (stand.z === 1 || stand.z === 2)));
    const stock = { iron_pickaxe: 1, iron_sword: 1, bread: 4, torch: 16 };
    const pick = { name: "iron_pickaxe", slot: 11, durability: 100 };
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          position,
          inventory: [pick],
          equipment: { hand: pick },
        },
      }) as unknown as PlayerBodyObservation;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock, position }),
        oreVisibleFrom,
        ironSites: () =>
          blocks.has(key(ore)) &&
          (position.z > 10 ||
            mode === "visible" ||
            ((mode === "occluded" || mode === "hot floor") &&
              position.x >= 7.5 &&
              position.z >= 1.5))
            ? [ore]
            : [],
      },
      agent,
    );
    const plan = () => room.provision(observe(), () => false);
    const first = plan();
    expect(first?.op).toEqual({
      kind: "move_to",
      position: { x: 8.5, y: 70, z: 0.5 },
      range: 2.8,
    });
    if (!first) throw Error("missing survey approach");
    await room.supply(
      first,
      async () => {
        position = { x: 6.5, y: 70, z: 0.5 };
        if (mode === "gone") blocks.delete(key(ore));
        return observe();
      },
      () => true,
    );
    const released = (next: ReturnType<typeof plan>) => {
      expect(next?.phase).not.toBe("鉄鉱石を見直せる足場へ移動");
      expect(next?.veinTarget).toBeUndefined();
      expect(next?.op?.kind).not.toBe("look");
      expect(next?.op?.kind).not.toBe("dig");
      expect(next?.op).not.toEqual(first.op);
      expect(next?.expectedBlock).not.toBe("iron_ore");
    };
    if (mode === "dig" || mode === "move_to") {
      await room.command(
        {
          command: { op: "mode", mode: "auto", locks: [mode] },
          request: crypto.randomUUID(),
          dimension: world.context().dimension,
        },
        operator,
      );
      const next = plan();
      expect(next?.phase).not.toBe("鉄鉱石を見直せる足場へ移動");
      expect(next?.op?.kind).not.toBe(mode);
      return;
    }
    if (mode === "gone") return released(plan());
    if (mode !== "visible") {
      const leg = plan();
      if (mode === "no clear stand") return released(leg);
      if (leg?.op?.kind !== "move_to") throw Error("missing alternate stand");
      const stand = leg.op.position;
      expect(
        oreVisibleFrom(
          { x: Math.floor(stand.x), y: stand.y, z: Math.floor(stand.z) },
          ore,
        ),
      ).toBe(true);
      await room.supply(
        leg,
        async () => {
          position = stand;
          return observe();
        },
        () => true,
      );
      if (mode === "still hidden") return released(plan());
    }
    const cut = plan();
    expect(cut?.op).toEqual({ kind: "dig", position: ore });
    if (!cut) throw Error("missing cut");
    await room.supply(
      cut,
      async () => {
        blocks.delete(key(ore));
        Object.assign(stock, { raw_iron: 1 });
        return observe();
      },
      () => true,
    );
    expect(blocks.has(key(ore))).toBe(false);
  },
);

it.each([
  "stone",
  "granite",
  "cobblestone",
  "stone_bricks",
  "support",
  "looking up",
  "diagonal",
  "masonry behind rock",
  "water",
  "gravel",
  "broken pick",
  "protected",
  "unseen rock",
  "gone",
  "dig locked",
  "gone before dig",
  "still hidden",
])("clears one visible rock before surveyed iron (%s)", async (mode) => {
  const { store, world, agent, blocks, operator, state } = setup();
  const ore = { x: 8, y: 71, z: 0 };
  const rock = { x: 7, y: 71, z: 0 };
  const arrival = { x: 6.5, y: 70, z: 0.5 };
  if (mode === "support") {
    // The vein itself has a floor and an adjacent landing. Only the
    // intervening stone supports the player at the end of the approach.
    Object.assign(ore, { x: 7, y: 68 });
    Object.assign(rock, { x: 6, y: 69 });
    arrival.x = 6.25;
    for (const x of [7, 8]) blocks.set(key({ x, y: 67, z: 0 }), "stone");
  } else if (mode === "looking up") {
    Object.assign(ore, { x: 7, y: 73 });
    rock.y = 72;
    blocks.set(key({ x: 6, y: 70, z: 0 }), "stone_slab");
    arrival.y = 70.5;
  } else if (mode === "diagonal") {
    // A landing one cell to the side and two below the target. The
    // overhead stone blocks the side view, leaving only the lower face.
    Object.assign(ore, { x: 5, y: 72, z: 1 });
    Object.assign(rock, { x: 5, y: 71, z: 1 });
    blocks.set(key({ x: 6, y: 72, z: 0 }), "stone");
    blocks.set(key({ x: 5, y: 72, z: 0 }), "stone");
    blocks.set(key({ x: 6, y: 72, z: 1 }), "stone");
  } else if (mode === "masonry behind rock") {
    ore.z = 1;
    // Multiple natural rocks can now be cleared. A wall farther along
    // the same ray must still prevent even the first cut.
    blocks.set(key({ ...rock, z: 1 }), "stone_bricks");
  } else if (mode === "water" || mode === "gravel") {
    blocks.set(key({ ...rock, y: rock.y + 1 }), mode);
  }
  const material = ["granite", "cobblestone", "stone_bricks"].includes(mode)
    ? mode
    : "stone";
  for (let z = 0; z <= 10; z++) blocks.set(key({ x: 6, y: 69, z }), "stone");
  blocks.set(key(ore), "iron_ore");
  blocks.set(key(rock), material);
  if (mode === "protected") {
    const s = state();
    s.zones.push({
      kind: "protect",
      dimension: "overworld",
      id: 101,
      a: rock,
      b: rock,
    });
    store.writeRoom(s);
  }
  const pick = { name: "iron_pickaxe", slot: 11, durability: 100 };
  const stock = { iron_pickaxe: 1, iron_sword: 1, bread: 4, torch: 16 };
  let position = { x: 6.5, y: 70, z: 10.5 };
  const observe = () =>
    ({
      ...view,
      self: {
        ...view.self,
        position,
        inventory: [pick],
        equipment: { hand: pick },
      },
    }) as unknown as PlayerBodyObservation;
  const visibleRock = () => mode !== "unseen rock" && blocks.has(key(rock));
  const exposed = () =>
    mode !== "still hidden" &&
    mode !== "masonry behind rock" &&
    !blocks.has(key(rock));
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      ironSites: () =>
        blocks.has(key(ore)) && (position.z > 10 || exposed()) ? [ore] : [],
      visibleFloor: (p) =>
        visibleRock() && key({ ...p, y: p.y - 1 }) === key(rock),
      oreVisibleFrom: (_stand, p) =>
        (key(p) === key(rock) && visibleRock()) ||
        (key(p) === key(ore) && exposed()),
    },
    agent,
  );
  const plan = () => room.provision(observe(), () => false);
  const first = plan();
  expect(first?.op).toEqual({
    kind: "move_to",
    position: { ...ore, x: ore.x + 0.5, z: ore.z + 0.5 },
    range: 2.8,
  });
  if (!first) throw Error("missing survey approach");
  await room.supply(
    first,
    async () => {
      position = arrival;
      if (mode === "broken pick") pick.durability = 0;
      if (mode === "gone") blocks.delete(key(ore));
      return observe();
    },
    () => true,
  );
  if (mode === "dig locked")
    await room.command(
      {
        command: { op: "mode", mode: "auto", locks: ["dig"] },
        request: crypto.randomUUID(),
        dimension: world.context().dimension,
      },
      operator,
    );
  const clear = plan();
  if (
    ![
      "stone",
      "granite",
      "looking up",
      "diagonal",
      "gone before dig",
      "still hidden",
    ].includes(mode)
  ) {
    expect(clear?.op?.kind).not.toBe("dig");
    return;
  }
  expect(clear?.op).toEqual({ kind: "dig", position: rock });
  if (!clear) throw Error("missing rock cut");
  if (mode === "gone before dig") blocks.delete(key(ore));
  const cut = vi.fn(async () => {
    blocks.delete(key(rock));
    return observe();
  });
  await room.supply(clear, cut, () => true);
  if (mode === "gone before dig") {
    expect(cut).not.toHaveBeenCalled();
    expect(world.block(rock)).toBe(material);
    return;
  }
  expect(cut).toHaveBeenCalledTimes(1);
  if (mode === "still hidden") {
    // Another obstruction appears after the cut. The old sighting must
    // authorize neither a second clearance nor a blind cut of the ore.
    blocks.set(key(rock), "granite");
    expect(plan()?.op?.kind).not.toBe("dig");
    expect(blocks.has(key(ore))).toBe(true);
    return;
  }
  const mine = plan();
  expect(mine?.op).toEqual({ kind: "dig", position: ore });
  if (!mine) throw Error("missing iron cut");
  await room.supply(
    mine,
    async () => {
      blocks.delete(key(ore));
      Object.assign(stock, { raw_iron: 1 });
      return observe();
    },
    () => true,
  );
  expect(blocks.has(key(ore))).toBe(false);
});

it.each(["mine", "gone", "locked", "protected", "masonry"] as const)(
  "opens an ore corner one visible block at a time (%s)",
  async (mode) => {
    const { store, world, agent, blocks, operator, state } = setup();
    const ore = { x: -139, y: 22, z: -9 };
    const landing = { x: -137.5, y: 22, z: -6.388 };
    // The eye ray to the south face crosses the upper corner first,
    // then crosses the x boundary just before dropping below y=23.
    const near = { x: -138, y: 23, z: -8 };
    const middle = { x: -139, y: 23, z: -8 };
    const last = { x: -139, y: 22, z: -8 };
    const path = [near, middle, last];
    const untouched = [
      { x: -138, y: 22, z: -8 },
      { x: -139, y: 23, z: -7 },
      { x: -139, y: 22, z: -7 },
      { ...ore, x: -138 },
    ];
    const upper = { ...ore, y: 23 };
    for (const p of [...path, ...untouched]) blocks.set(key(p), "stone");
    blocks.set(key(ore), "iron_ore");
    blocks.set(key(upper), "iron_ore");
    blocks.set(key({ x: -138, y: 21, z: -7 }), "stone");
    for (let z = -18; z <= -7; z++)
      blocks.set(key({ x: -137, y: 21, z }), "stone");
    if (mode === "masonry") blocks.set(key(near), "stone_bricks");
    if (mode === "protected") {
      const s = state();
      s.zones.push({
        kind: "protect",
        dimension: "overworld",
        id: 1,
        a: near,
        b: near,
      });
      store.writeRoom(s);
    }
    const pick = { name: "iron_pickaxe", slot: 11, durability: 100 };
    const stock = {
      iron_pickaxe: 1,
      iron_sword: 1,
      bread: 4,
      torch: 16,
      raw_iron: 0,
    };
    let position = { x: -136.5, y: 22, z: -17.5 };
    const observe = () =>
      ({
        ...view,
        self: {
          ...view.self,
          position,
          inventory: [pick],
          equipment: { hand: pick },
        },
      }) as unknown as PlayerBodyObservation;
    const screen = () => path.find((p) => blocks.has(key(p)));
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock, position }),
        ironSites: () =>
          blocks.has(key(ore)) && (position.z < ore.z || !screen())
            ? [ore]
            : [],
        visibleFloor: (p) => {
          const visible = screen() ?? ore;
          return key({ ...p, y: p.y - 1 }) === key(visible);
        },
        oreVisibleFrom: (_stand, p) => !screen() && key(p) === key(ore),
      },
      agent,
    );
    const plan = () => room.provision(observe(), () => false);
    const approach = plan();
    expect(approach?.op).toEqual({
      kind: "move_to",
      position: { ...ore, x: -138.5, z: -8.5 },
      range: 2.8,
    });
    if (!approach) throw Error("missing approach");
    await room.supply(
      approach,
      async () => {
        position = landing;
        return observe();
      },
      () => true,
    );
    if (mode === "protected" || mode === "masonry") {
      expect(plan()?.op?.kind).not.toBe("dig");
      return;
    }
    for (const p of [...path, ore]) {
      const action = plan();
      expect(action?.op).toEqual({ kind: "dig", position: p });
      if (!action) throw Error("missing cut");
      await room.supply(
        action,
        async (op) => {
          expect(op).toEqual({ kind: "dig", position: p });
          blocks.delete(key(p));
          if (p === ore) stock.raw_iron++;
          return observe();
        },
        () => true,
      );
      expect(blocks.has(key(p))).toBe(false);
      if (p === near && mode !== "mine") {
        if (mode === "gone") blocks.delete(key(ore));
        else
          await room.command(
            {
              command: { op: "mode", mode: "auto", locks: ["dig"] },
              request: crypto.randomUUID(),
              dimension: world.context().dimension,
            },
            operator,
          );
        expect(plan()?.op?.kind).not.toBe("dig");
        expect(world.block(middle)).toBe("stone");
        return;
      }
    }
    expect(stock.raw_iron).toBe(1);
    expect(world.block(upper)).toBe("iron_ore");
    for (const p of untouched) expect(world.block(p)).toBe("stone");
  },
);

it.each([
  "survey",
  "visible",
  "gone",
  "obscured",
  "expired",
  "no floor",
  "stalled",
])("rechecks a nearby vein only after actual progress (%s)", async (mode) => {
  const { store, world, agent, blocks } = setup();
  const p = { ...origin, x: 23 };
  blocks.set(key(p), "iron_ore");
  if (mode !== "no floor")
    for (let x = 18; x < 23; x++) blocks.set(key({ x, y: 69, z: 0 }), "stone");
  let position = origin;
  const stock = { iron_pickaxe: 1, iron_sword: 1, bread: 4, torch: 16 };
  let seen = true;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      ironSites: () => (mode === "survey" && seen ? [p] : []),
    },
    agent,
  );
  const plan = () =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          inventory: [{ name: "iron_pickaxe", slot: 11, durability: 100 }],
          equipment: { hand: { name: "iron_pickaxe", durability: 100 } },
        },
        perception: {
          ...view.perception,
          blocks:
            seen && mode !== "survey"
              ? [
                  {
                    name: "iron_ore",
                    position: { ...p, dimension: "overworld" },
                    distance: p.x - position.x,
                  },
                ]
              : [],
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  const first = plan();
  if (first?.op?.kind !== "move_to" || first.op.position.x !== 23.5)
    throw Error("expected iron approach");
  await room.supply(
    first,
    async () => {
      position = { ...origin, x: 18.5, z: 0.5 };
      return null;
    },
    () => true,
  );
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + (mode === "expired" ? 16000 : 1000));
  onTestFinished(() => clock.mockRestore());
  seen = false;
  if (mode === "gone") blocks.delete(key(p));
  const look = plan();
  if (mode === "gone" || mode === "expired") {
    expect(look?.op?.kind).not.toBe("look");
    expect(look?.op).not.toEqual(first.op);
    return;
  }
  if (look?.op?.kind !== "look") throw Error("expected local check");
  await room.supply(
    look,
    async () => view,
    () => true,
  );
  seen = mode !== "obscured";
  const leg = plan();
  expect(leg?.op).not.toEqual(first.op);
  if (!seen || mode === "no floor") {
    expect(leg?.veinTarget).toBeUndefined();
    expect(leg?.op?.kind).not.toBe("look");
    expect(leg?.op?.kind).not.toBe("dig");
    return;
  }
  expect(leg?.veinTarget).toEqual(p);
  if (leg?.op?.kind !== "move_to") throw Error("expected foothold");
  const dest = leg.op.position;
  await room.supply(
    leg,
    async () => {
      if (mode === "stalled") return null;
      position = dest;
      return view;
    },
    () => true,
  );
  clock.mockReturnValue(Date.now() + 1000);
  if (mode === "stalled") {
    const next = plan();
    expect(next?.veinTarget).toBeUndefined();
    expect(next?.op).not.toEqual(first.op);
  } else {
    const cut = plan();
    expect(cut?.op).toEqual({ kind: "dig", position: p });
    if (!cut) throw Error();
    await room.supply(
      cut,
      async () => {
        seen = false;
        blocks.delete(key(p));
        Object.assign(stock, { raw_iron: 1 });
        return view;
      },
      () => true,
    );
    const next = plan();
    expect(next?.op).not.toEqual(cut.op);
    expect(next?.op).not.toEqual(first.op);
    expect(next?.op?.kind).not.toBe("look");
  }
});
