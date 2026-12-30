import { initial as initialExperience } from "../../src/control/outcomes.js";
import { prepare, remaining } from "../../src/control/expedition.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { randomUUID } from "node:crypto";
import { it, expect, vi, onTestFinished } from "vitest";
import { recordWork } from "../../src/control/provision-policy.js";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import { roomSchema } from "../../src/control/model.js";
import {
  afterTreeStep,
  continueTree,
  timberStep,
  type World,
} from "../../src/control/planning.js";
import { origin, target, view, setup } from "./control-room-fixture.js";

function spruceCut(mode: string, blocks = new Map<string, string>()) {
  const root = { ...origin, x: 3 };
  const first = { ...root, y: root.y + 1 };
  const leaf = { ...first, x: first.x - 1 };
  const other = { ...origin, x: -9 };
  blocks.set(key({ ...root, y: 69 }), "podzol");
  for (let y = 70; y < 77; y++) blocks.set(key({ ...root, y }), "spruce_log");
  blocks.set(key({ ...root, y: 77 }), "spruce_leaves");
  for (const p of [
    leaf,
    { ...first, x: 4 },
    { ...first, z: -1 },
    { ...first, z: 1 },
  ])
    blocks.set(key(p), "spruce_leaves");
  if (mode === "clear") blocks.delete(key(leaf));
  if (mode === "oak leaves") blocks.set(key(leaf), "oak_leaves");
  if (mode === "stone") blocks.set(key(leaf), "stone");
  blocks.set(key({ ...other, y: 69 }), "grass_block");
  blocks.set(key(other), "birch_log");
  blocks.set(key({ ...other, y: 71 }), "birch_leaves");
  const world: World = {
    block: (p) => blocks.get(key(p)) ?? "air",
    recipe: () => undefined,
    context: () => ({
      position: { ...origin, x: 0.5, z: 0.5 },
      dimension: "overworld",
      day: 1,
      tick: 500,
      food: 20,
      health: 20,
      rain: false,
      away: true,
      stock: {},
    }),
    trees: () => (mode === "no route" ? [root] : [root, other]),
    visibleFloor: (p) => {
      const below = key({ ...p, y: p.y - 1 });
      if (below === key(leaf))
        return mode !== "hidden leaf" && blocks.has(below);
      return below === key(first) && !blocks.has(key(leaf));
    },
    timberRoute: (trees) => {
      // A route to a distant tree can still exist when the near cut is hidden.
      const target = trees.find(
        (p) => key(p) === key(other) || !blocks.has(key(leaf)),
      );
      return target ? { target } : undefined;
    },
  };
  const c = world.context();
  const step = timberStep(
    world,
    c,
    "tree",
    (p) => mode !== "protected log" || key(p) !== key(first),
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    (a) =>
      mode !== "protected leaf" ||
      (a.op?.kind === "dig" && key(a.op.position) !== key(leaf)),
  );
  return { world, c, blocks, root, first, leaf, other, step };
}

it.each([
  "no route",
  "distant alternative",
  "clear",
  "oak leaves",
  "stone",
  "hidden leaf",
  "protected leaf",
  "protected log",
])("checks the first cut of a nearby tall spruce (%s)", (mode) => {
  const { world, c, blocks, root, first, leaf, other, step } = spruceCut(mode);
  const cut = { kind: "dig", position: first };
  if (mode === "clear") {
    expect(step?.op).toEqual(cut);
    return;
  }
  if (mode !== "no route" && mode !== "distant alternative") {
    expect(step).toMatchObject({ timber: other, op: { kind: "move_to" } });
    return;
  }
  expect(step).toMatchObject({
    timber: root,
    expectedBlock: "spruce_leaves",
    op: { kind: "dig", position: leaf },
  });
  if (!step?.harvest || step.op?.kind !== "dig") throw Error("missing tree");
  blocks.delete(key(step.op.position));
  expect(afterTreeStep(world, step.harvest, step.op)).toBe(false);
  expect(continueTree(world, c, step.harvest, () => false)).toMatchObject({
    timber: root,
    expectedBlock: "spruce_log",
    op: cut,
  });
  expect(step.harvest.logs.at(-1)).toEqual(root);
});

it.each(["gone", "protected", "locked"])(
  "rechecks the trunk immediately before clearing a leaf (%s)",
  async (change) => {
    const { room, send, world, blocks } = setup();
    const { first, leaf, step } = spruceCut("no route", blocks);
    if (step?.op?.kind !== "dig") throw Error("missing leaf cut");
    expect(step.op.position).toEqual(leaf);
    let checked = false;
    await room.supply(
      step,
      async (_op, _phase, _expected, confirm) => {
        expect(confirm?.()).toBe(true);
        if (change === "gone") blocks.delete(key(first));
        else if (change === "protected")
          await send({
            op: "zone",
            zone: { kind: "protect", a: first, b: first },
          });
        else await send({ op: "mode", mode: "auto", locks: ["dig"] });
        checked = true;
        if (!confirm?.()) return null;
        blocks.delete(key(leaf));
        return view;
      },
      () => true,
    );
    expect(checked).toBe(true);
    expect(world.block(leaf)).toBe("spruce_leaves");
  },
);

it("retries a missed fourth log after walking under a birch", async () => {
  const { world, blocks, agent, store } = setup();
  const root = { ...origin, x: 3 };
  const at = (n: number) => ({ ...root, y: root.y + n });
  blocks.set(key(at(-1)), "grass_block");
  for (let i = 0; i < 6; i++) blocks.set(key(at(i)), "birch_log");
  blocks.set(key(at(6)), "birch_leaves");
  let position = origin,
    cut = 0,
    miss = false;
  const w = {
    ...world,
    trees: () => [root],
    context: () => ({ ...world.context(), position }),
    visibleFloor: (p: Point) => p.y === root.y + cut + 1,
  };
  const room = new ControlRoom(store, w, agent);
  const first = timberStep(w, w.context(), "tree", () => true);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (let i = 0; i < 8; i++) {
      const a = i ? room.provision(view, () => false) : first;
      if (!a?.op) throw Error("tree abandoned");
      await room.supply(
        a,
        async (op) => {
          if (op.kind === "move_to") {
            position = op.position;
            return view;
          }
          if (op.kind !== "dig") throw Error("tree abandoned");
          expect(op.position).toEqual(at(cut));
          if (cut === 3 && !miss) {
            miss = true;
            return null;
          }
          if (miss) expect(Math.floor(position.x)).toBe(root.x);
          blocks.delete(key(op.position));
          cut++;
          return view;
        },
        () => true,
      );
      vi.setSystemTime(Date.now() + 600);
    }
    expect(cut).toBe(6);
  } finally {
    vi.useRealTimers();
  }
});

it.each([5, 7, 9])(
  "finishes a %i-log tree and branch before leaving, without a torch order",
  async (height) => {
    const { world, blocks, agent, store } = setup();
    const root = { ...origin, x: 3 };
    const put = (dx: number, dy: number, item: string, z = 0) =>
      blocks.set(key({ x: root.x + dx, y: root.y + dy, z }), item);
    for (const x of [0, 2]) {
      put(x, -1, "grass_block");
      for (let y = 0; y < height; y++) put(x, y, "oak_log");
      put(x, height, "oak_leaves");
    }
    put(1, height - 1, "oak_log");
    put(1, height, "oak_leaves");
    put(0, 3, "oak_log", 1);
    put(0, 4, "oak_leaves", 1);
    put(0, 3, "oak_planks", 2);
    put(1, -1, "dirt");
    let position = origin;
    const stock = { dirt: 8, oak_log: 0 };
    const w = {
      ...world,
      trees: () => [root],
      context: () => ({ ...world.context(), position, stock }),
      visibleFloor: (p: Point) => world.block({ ...p, y: p.y - 1 }) !== "air",
    };
    const room = new ControlRoom(store, w, agent);
    const first = timberStep(w, w.context(), "tree", () => true);
    if (!first) throw Error();
    const cuts: Point[] = [];
    for (let i = 0; i < 40; i++) {
      const action = i ? room.provision(view, () => false) : first;
      if (!action?.op || (!action.harvest && i && action.op.kind !== "move_to"))
        break;
      await room.supply(
        action,
        async (op, _, expected, confirm) => {
          if (op.kind === "dig") {
            expect(world.block(op.position)).toBe(expected);
            expect(confirm).toBeDefined();
            if (expected === "oak_log") {
              cuts.push(op.position);
              stock.oak_log++;
            }
            blocks.delete(key(op.position));
            if (
              position.y === op.position.y + 1 &&
              Math.floor(position.x) === op.position.x
            )
              position = { ...position, y: position.y - 1 };
          } else if (op.kind === "move_to") {
            position = op.position;
          } else if (op.kind === "place") {
            blocks.set(key(op.position), op.item);
            stock.dirt--;
          }
          return view;
        },
        () => true,
      );
      if (cuts.length === height + 1) break;
    }
    expect(cuts).toHaveLength(height + 1);
    expect(cuts.every((p) => p.x < 5 && p.z === 0)).toBe(true);
    expect(
      Array.from(blocks.values()).filter((n) => n === "oak_log"),
    ).toHaveLength(height + 1);
    expect(
      Array.from(blocks.values()).filter((n) => n === "dirt"),
    ).toHaveLength(1);
    if (height >= 7) expect(cuts.at(-1)).toEqual(root);
  },
);

it("does not shuttle between a failed recipe and a failed tree while both cool down", async () => {
  const { world, store, agent, blocks } = setup();
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const tree = { ...origin, x: 8 };
  blocks.set(key(target), "crafting_table");
  blocks.set(key(tree), "birch_log");
  blocks.set(key({ ...tree, y: 69 }), "dirt");
  blocks.set(key({ ...tree, y: 71 }), "birch_leaves");
  const stock = {
    bread: 4,
    iron_sword: 1,
    iron_pickaxe: 1,
    stick: 4,
    cobbled_deepslate: 3,
    stone_hoe: 1,
    stone_shovel: 1,
  };
  let position = origin;
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      recipe: survey.recipe.bind(survey),
      trees: () => [tree],
    },
    agent,
  );
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const next = () => room.provision(view, () => false);
  const fail = async (op: Partial<PlayerOperation>) => {
    const a = next();
    expect(a?.op).toMatchObject(op);
    if (!a) throw Error();
    await room.supply(
      a,
      async () => null,
      () => true,
    );
    now += 1000;
  };
  try {
    await fail({ kind: "craft", item: "stone_axe" });
    expect(next()?.op).toMatchObject({ kind: "move_to", position: { x: 8.5 } });
    position = { ...origin, x: 7 };
    await fail({ kind: "dig", position: tree });
    expect(next()?.op).toBeUndefined();
    position = origin;
    now += 21000;
    expect(next()?.op).toBeUndefined();
    now += 61000;
    expect(next()?.op).toMatchObject({ kind: "craft", item: "stone_axe" });
  } finally {
    clock.mockRestore();
  }
});

it.each([false, true])(
  "avoids a timber round trip while recovering and resumes after eating (field %s)",
  async (field) => {
    const { store, world, agent, blocks, state } = setup();
    const s = state();
    const anchor = { x: 16, y: 69, z: 0 };
    if (field)
      s.garden = {
        dimension: "overworld",
        anchor,
        plots: [0, 1, 2, 3].map((z) => ({ ...anchor, z })),
      };
    s.landmarks = { home: origin };
    store.writeRoom(s);
    const trunk = { ...origin, x: 13 };
    const survey = new Survey(
      () => ({ registry: minecraftData("1.21.11") }) as unknown as Bot,
      "test",
    );
    blocks.set(key(trunk), "birch_log");
    blocks.set(key({ ...trunk, y: 69 }), "dirt");
    blocks.set(key({ ...trunk, y: 71 }), "birch_leaves");
    let position = origin,
      health = 8,
      food = 12;
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          position,
          health,
          food,
          stock: { cobblestone: 3, wheat: 2, stone_sword: 1 },
        }),
        recipe: survey.recipe.bind(survey),
        trees: () => [trunk],
        foodCrops: () => [],
        safeApproach: () => true,
      },
      agent,
    );
    const next = () => room.provision(view, () => false);
    if (field) {
      const visit = next();
      expect(visit?.visitField).toBe(true);
      if (!visit) throw Error();
      await room.supply(
        visit,
        async () => {
          position = { ...origin, x: 16 };
          return view;
        },
        () => true,
      );
    } else position = { ...origin, x: 16 };
    expect(next()?.retreat).toBe(true);
    position = origin;
    expect(next()?.timber).toBeUndefined();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
    onTestFinished(() => {
      clock.mockRestore();
    });
    health = 18;
    food = 20;
    expect(next()?.timber).toEqual(trunk);
  },
);

it("checks the timber destination before crossing the hungry return boundary", () => {
  const { store, world, agent, blocks, state } = setup();
  const s = state();
  s.landmarks = { home: origin };
  store.writeRoom(s);
  const trunk = { ...origin, x: 66 };
  for (let x = 0; x < 70; x++)
    for (let z = -2; z <= 2; z++)
      blocks.set(key({ x, y: origin.y - 1, z }), "grass_block");
  for (const x of [52, 55, 56, 66]) {
    blocks.set(key({ ...trunk, x }), "birch_log");
    blocks.set(key({ ...trunk, x, y: origin.y + 1 }), "birch_leaves");
  }
  const plan = (
    health: number,
    food: number,
    x = 44,
    local = false,
    detour = false,
  ) =>
    new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          health,
          food,
          position: { ...origin, x },
          stock: { cobblestone: 3, wheat: 2, stone_sword: 1 },
        }),
        trees: () =>
          local
            ? [trunk, { ...trunk, x: detour ? 52 : 56 }, { ...trunk, x: 55 }]
            : [trunk],
        timberRoute: ([target]) =>
          target
            ? {
                target,
                ...(detour && target.x === 52
                  ? { via: { ...origin, x: 60 } }
                  : {}),
              }
            : undefined,
        foodCrops: () => [],
        safeApproach: () => true,
      },
      agent,
    ).provision(view, () => false);
  expect(plan(12.9, 13, 66)?.retreat).toBe(true);
  expect(plan(12.9, 13)?.timber).toBeUndefined();
  // The block at x=56 sends the walker to 56.5. A closer tree may
  // still have its only approach past the return boundary.
  for (const detour of [false, true])
    expect(plan(12.9, 13, 44, true, detour)?.timber).toEqual({
      ...trunk,
      x: 55,
    });
  expect(plan(14, 13)?.timber).toEqual(trunk);
  expect(plan(12.9, 18)?.timber).toEqual(trunk);
});

it.each([
  "reachable",
  "hidden",
  "leaf",
  "split drops",
  "out of reach",
  "stump",
  "distant",
  "insufficient",
  "branch",
  "wounded",
  "no sight check",
] as const)(
  "keeps a pickup at the stump only for an immediately reachable trunk cut (%s)",
  async (variant) => {
    const { world, store, agent, blocks } = setup();
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
    const root = { ...origin, x: 46 },
      upper = {
        ...root,
        y: variant === "out of reach" ? 76 : 71,
        x: variant === "branch" ? 47 : 46,
      };
    blocks.set(key(root), "birch_log");
    blocks.set(key(upper), "birch_log");
    blocks.set(key({ ...root, y: 69 }), "dirt");
    if (variant === "leaf")
      blocks.set(key({ ...upper, x: 45 }), "birch_leaves");
    const room = new ControlRoom(
      store,
      {
        ...world,
        ...(variant === "no sight check"
          ? {}
          : {
              visibleFloor: (p: Point) =>
                variant !== "hidden" && (variant !== "leaf" || p.x === 45),
            }),
        context: () => ({
          ...world.context(),
          stock: { bread: 4, stone_axe: 1 },
          health: variant === "wounded" ? 10 : 20,
          position: { ...origin, x: 44 },
        }),
      },
      agent,
    );
    const harvest = {
      dimension: "overworld",
      root,
      log: "birch_log",
      logs: [root, upper],
      stump: variant === "stump",
      scaffold: [],
    };
    await room.supply(
      {
        phase: "伐採",
        timber: root,
        harvest,
        op: { kind: "dig", position: root },
        expectedBlock: "birch_log",
      },
      async () => {
        blocks.delete(key(root));
        return view;
      },
      () => true,
    );
    const inventory =
      variant === "insufficient" || variant === "split drops"
        ? Array.from({ length: 36 }, (_, i) => ({
            slot: 9 + i,
            name: i === 0 ? "birch_log" : "dirt",
            count: i === 0 ? (variant === "split drops" ? 62 : 63) : 64,
            stackSize: 64,
          }))
        : [];
    const item = {
      id: 11,
      distance: 2.5,
      position: {
        dimension: "overworld",
        x: variant === "distant" ? 41.5 : 46.5,
        y: 70,
        z: 0.5,
      },
      droppedItem: { name: "birch_log", count: 1 },
    };
    const observed = {
      ...view,
      self: { ...view.self, inventory },
      perception: {
        ...view.perception,
        nearbyDroppedItems: {
          entities:
            variant === "split drops" ? [item, { ...item, id: 12 }] : [item],
        },
      },
    } as unknown as PlayerBodyObservation;
    const next = () => room.provision(observed, () => false);
    if (variant === "reachable") {
      const cut = next();
      expect(cut?.op).toEqual({ kind: "dig", position: upper });
      if (!cut) throw Error();
      await room.supply(
        cut,
        async () => {
          blocks.delete(key(upper));
          return view;
        },
        () => true,
      );
    }
    expect(next()?.op).toEqual({ kind: "collect_item", entityId: 11 });
  },
);

it.each([
  "falling",
  "previous",
  "both",
  "lower",
  "other",
  "held",
  "near",
  "blocked",
  "far",
  "lost",
  "expired",
] as const)(
  "handles the last falling log without chasing unrelated drops (%s)",
  async (variant) => {
    const { world, store, agent, blocks } = setup();
    store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
    const root = { ...origin, x: 46 },
      upper = { ...root, y: 73 };
    blocks.set(key(upper), "birch_log");
    blocks.set(key({ ...root, y: 69 }), "dirt");
    const stock = { birch_log: 3, bread: 4, stone_axe: 1 };
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({
          ...world.context(),
          stock: { ...stock },
          position: { ...origin, x: 45 },
        }),
      },
      agent,
    );
    const harvest = {
      dimension: "overworld",
      root,
      log: "birch_log",
      logs: [upper],
      stump: false,
      scaffold: [],
    };
    // During the last cut the previous drop may reach the inventory
    // while the final one is still directly above the cleared column.
    const delayed = variant === "previous" || variant === "both";
    if (delayed) {
      const penultimate = { ...upper, y: 72 };
      harvest.logs.unshift(penultimate);
      blocks.set(key(penultimate), "birch_log");
      await room.supply(
        {
          phase: "伐採",
          timber: root,
          harvest,
          op: { kind: "dig", position: penultimate },
          expectedBlock: "birch_log",
        },
        async () => {
          blocks.delete(key(penultimate));
          return view;
        },
        () => true,
      );
    }
    await room.supply(
      {
        phase: "伐採",
        timber: root,
        harvest,
        op: { kind: "dig", position: upper },
        expectedBlock: "birch_log",
      },
      async () => {
        blocks.delete(key(upper));
        if (variant === "blocked") blocks.set(key({ ...root, y: 71 }), "stone");
        if (variant === "held" || delayed) stock.birch_log++;
        if (variant === "both") stock.birch_log++;
        return view;
      },
      () => true,
    );
    if (variant === "expired") {
      const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3000);
      onTestFinished(() => {
        clock.mockRestore();
      });
    }
    const item = {
      id: 11,
      distance: 3.4,
      position: {
        dimension: "overworld",
        x: variant === "far" ? 50 : 46.5,
        y: variant === "lower" ? 67 : variant === "near" ? 70 : 73.1,
        z: 0.5,
      },
      droppedItem: {
        name: variant === "other" ? "oak_log" : "birch_log",
        count: 1,
      },
    };
    const observed = {
      ...view,
      perception: {
        ...view.perception,
        nearbyDroppedItems: { entities: variant === "lost" ? [] : [item] },
      },
    } as unknown as PlayerBodyObservation;
    const next = () => room.provision(observed, () => false);
    const picked = next();
    if (variant === "falling" || variant === "near" || variant === "previous") {
      expect(picked?.op).toEqual({ kind: "collect_item", entityId: 11 });
      if (!picked) throw Error();
      await room.supply(
        picked,
        async () => null,
        () => true,
      );
      expect(next()?.op?.kind).not.toBe("collect_item");
    } else expect(picked?.op?.kind).not.toBe("collect_item");
  },
);

it("replans a blocked timber return and processes one log after navigation fails", async () => {
  const { world, store, agent, blocks } = setup();
  store.writeRoom(roomSchema.parse({ landmarks: { home: origin } }));
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const trunk = { ...origin, x: 46 };
  blocks.set(key(trunk), "birch_log");
  const stock = { birch_log: 0, bread: 4, stone_axe: 1 };
  const room = new ControlRoom(
    store,
    {
      ...world,
      context: () => ({
        ...world.context(),
        stock,
        position: { ...origin, x: 45 },
      }),
      recipe: survey.recipe.bind(survey),
    },
    agent,
  );
  await room.supply(
    {
      phase: "伐採",
      timber: trunk,
      op: { kind: "dig", position: trunk },
      expectedBlock: "birch_log",
    },
    async () => {
      blocks.delete(key(trunk));
      stock.birch_log = 2;
      return view;
    },
    () => true,
  );
  const next = (stage: "selection" | "preview" = "selection") =>
    room.provision(view, () => false, stage);
  const back = next();
  expect(back?.op).toMatchObject({ kind: "move_to", position: { x: 0.5 } });
  if (!back) throw Error();
  let active = true;
  await room.supply(
    back,
    async () => {
      active = false;
      return null;
    },
    () => active,
    () => true,
  );
  // Cargo still has a destination. Contact must not restart logging.
  expect(next()?.op).toEqual(back.op);
  await room.supply(
    back,
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const craft = { kind: "craft", item: "birch_planks", count: 4 };
  expect(next("preview")?.op).toEqual(craft);
  expect(next()?.op).toEqual(craft);
});

it.each([
  "early",
  "shelter",
  "interrupted",
  "deadline",
  "late crossing",
  "miss with neighbor",
  "miss alone",
  "far",
  "available",
  "gone",
  "expired",
  "no seeds",
  "sowing locked",
  "seeds recovered",
] as const)(
  "rechecks a nearby timber approach past the workshop boundary during the exploration pause (%s)",
  async (condition) => {
    const { store, world, agent, blocks, state, operator } = setup();
    const s = state();
    s.landmarks = { home: origin };
    s.experience = initialExperience("overworld", Date.now());
    s.experience.alarm = "鉄の工程が15分停滞";
    const timed = [
      "early",
      "shelter",
      "interrupted",
      "deadline",
      "late crossing",
      "far",
    ].includes(condition);
    if (!timed)
      s.experience.side = { since: 1, until: 2, reason: "照明", steps: 10 };
    prepare(s, { ...world.context(), stock: {} }, Date.now());
    if (!s.expedition) throw Error();
    Object.assign(s.expedition, { made: 68, used: 9, frequent: true });
    const plot = { ...origin, z: 2 };
    if (
      condition === "no seeds" ||
      condition === "sowing locked" ||
      condition === "seeds recovered"
    ) {
      s.replant = { dimension: "overworld", position: plot };
      blocks.set(key({ ...plot, y: 69 }), "farmland");
    }
    if (condition === "sowing locked") s.locks.push("place");
    store.writeRoom(s);
    const stock = {
      bread: 10,
      torch: 59,
      stone_pickaxe: 1,
      stone_sword: 1,
      stone_axe: 1,
      stone_shovel: 1,
      stone_hoe: 1,
      stick: 10,
      raw_iron: 22,
      wheat_seeds: condition === "sowing locked" ? 1 : 0,
    };
    const trunk = { ...origin, x: condition === "far" ? 90 : 20 };
    blocks.set(key(trunk), "birch_log");
    blocks.set(key({ ...trunk, y: 69 }), "dirt");
    blocks.set(key({ ...trunk, y: 71 }), "birch_leaves");
    const neighbor = { ...trunk, z: 2 };
    const trees = [trunk];
    let position = origin;
    const w = {
      ...world,
      context: () => ({ ...world.context(), stock, position }),
      trees: () => trees,
    };
    const room = new ControlRoom(store, w, agent);
    // Seed a completed return so the real exploration pause and replan run.
    // eslint-disable-next-line @typescript-eslint/dot-notation
    const trip = room["provisioner"]["prospect"];
    trip.resumeWorkshop(w.context(), origin, origin);
    trip.recordResult(
      { survey: origin, phase: "return", returning: true },
      true,
    );
    const next = () => room.provision(view, () => false);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    if (condition === "deadline") clock.mockReturnValue(trip.resumeAt - 11000);
    if (condition === "late crossing")
      clock.mockReturnValue(trip.resumeAt - 90000);
    if (condition === "shelter") {
      const inside = room.provision(
        view,
        () => false,
        "selection",
        (p) => p.x < 5,
      );
      expect(inside?.timber).toBeUndefined();
      clock.mockReturnValue(trip.resumeAt - 120000);
    }
    const start = next();
    if (condition === "deadline" || condition === "far") {
      expect(start?.timber).toBeUndefined();
      clock.mockReturnValue(trip.resumeAt + 1);
      expect(next()?.timber).toEqual(trunk);
      return;
    }
    expect(start?.phase).toContain("原木を採取");
    if (!start || start.op?.kind !== "move_to") throw Error();
    if (condition === "interrupted") {
      const send = (command: unknown) =>
        room.command(
          { command, request: randomUUID(), dimension: "overworld" },
          operator,
        );
      for (const priority of [50, 80]) {
        await send({
          op: "add",
          plan: {
            title: "move",
            goal: "",
            priority,
            schedule: { when: "now" },
            deadline: null,
            intent: { kind: "move", target },
          },
          urgent: false,
        });
      }
      expect(room.ready()?.priority).toBe(80);
      const execute = vi.fn();
      await room.supply(start, execute, () => true);
      expect(execute).not.toHaveBeenCalled();
      await send({ op: "stop" });
      const restored = new ControlRoom(store, w, agent);
      expect(store.snapshot().stopped).toBe(true);
      expect(restored.provision(view, () => false)).toBeUndefined();
      expect(state().expedition?.made).toBe(68);
      expect(
        state()
          .jobs.map((j) => j.priority)
          .sort(),
      ).toEqual([50, 80]);
      return;
    }
    await room.supply(
      start,
      async () => {
        position = { ...origin, x: 18 };
        return view;
      },
      () => true,
    );
    if (condition === "gone") {
      blocks.delete(key(trunk));
      room.provision(view, () => false, "preview");
      blocks.set(key(trunk), "birch_log");
      expect(room.provision(view, () => false, "preview")?.timber).toEqual(
        trunk,
      );
      blocks.delete(key(trunk));
    }
    if (condition === "expired") {
      clock.mockReturnValue(Date.now() + 121000);
    }
    if (condition === "seeds recovered") stock.wheat_seeds = 1;
    if (condition === "late crossing")
      clock.mockReturnValue(trip.resumeAt - 11000);
    const after = next();
    if (condition === "miss with neighbor" || condition === "miss alone") {
      if (!after || after.op?.kind !== "dig") throw Error("expected first cut");
      await room.supply(
        after,
        async () => null,
        () => true,
      );
      if (condition === "miss with neighbor") {
        trees.push(neighbor);
        blocks.set(key(neighbor), "birch_log");
        blocks.set(key({ ...neighbor, y: 69 }), "dirt");
        blocks.set(key({ ...neighbor, y: 71 }), "birch_leaves");
        clock.mockReturnValue(Date.now() + 800);
        const retry = next();
        expect(retry).toMatchObject({
          timber: neighbor,
          op: { kind: "dig", position: neighbor },
        });
        if (!retry) throw Error();
        await room.supply(
          retry,
          async () => null,
          () => true,
        );
      }
      clock.mockReturnValue(Date.now() + 800);
      expect(next()?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, z: 0.5 },
      });
      position = origin;
      clock.mockReturnValue(Date.now() + 61000);
      expect(next()?.timber).toBeUndefined();
      clock.mockReturnValue(Date.now() + 121000);
      expect(next()?.timber).toEqual(trunk);
      return;
    }
    if (condition === "seeds recovered") {
      expect(after?.phase).toContain("植え直す");
      expect(after?.op).toMatchObject({
        kind: "move_to",
        position: { z: 2.5 },
      });
    } else if (condition === "expired" || condition === "gone") {
      expect(after?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5, z: 0.5 },
      });
    } else {
      expect(after?.op).toMatchObject({ kind: "dig", position: trunk });
    }
    if (s.replant) expect(state().replant).toEqual(s.replant);
    expect(remaining(state())).toBe(60);
  },
);

it.each([
  "continue",
  "blocked",
  "late",
  "expired",
  "no route",
  "valley",
  "contact",
  "cancel",
] as const)(
  "rechecks the timber leg when the shovel recipe competes with charcoal (%s)",
  async (condition) => {
    const { world, store, agent, blocks } = setup();
    const experience = initialExperience("overworld", Date.now());
    if (condition === "valley") experience.depart = Date.now();
    store.writeRoom(
      roomSchema.parse({ landmarks: { home: origin }, experience }),
    );
    const registry = minecraftData("1.21.11");
    const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
    const trunk = { ...origin, x: 46 },
      via = { ...origin, x: 13, y: condition === "valley" ? 62 : origin.y };
    const stock = {
      bread: 4,
      stone_axe: 1,
      stone_pickaxe: 1,
      stone_sword: 1,
      stick: 3,
    };
    let position = origin,
      tick = 300,
      blocked = false;
    for (const [p, n] of [
      [trunk, "birch_log"],
      [{ ...trunk, y: 69 }, "dirt"],
      [{ ...trunk, y: 71 }, "birch_leaves"],
      [target, "chest"],
      [{ ...origin, z: 2 }, "crafting_table"],
    ] as const)
      blocks.set(key(p), n);
    const room = new ControlRoom(
      store,
      {
        ...world,
        context: () => ({ ...world.context(), stock, position, tick }),
        recipe: survey.recipe.bind(survey),
        baseChests: () => [target],
        trees: () => [trunk],
        safeApproach: (p) => !blocked || p.x < 20,
        timberRoute: () =>
          ["no route", "contact", "cancel"].includes(condition) &&
          position.x > 0
            ? undefined
            : {
                target: trunk,
                via: position.x === 0 ? via : { ...via, x: 26 },
              },
      },
      agent,
    );
    const next = () =>
      room.provision(
        { ...view, perception: { ...view.perception, blocks: [] } },
        () => false,
      );
    async function perform(kind: string) {
      const a = next();
      expect(a?.op?.kind).toBe(kind);
      if (!a) throw Error();
      await room.supply(
        a,
        async (op) => {
          if (op.kind === "move_to") position = { ...op.position };
          return {
            ...view,
            window: {
              id: 1,
              type: "minecraft:generic_9x3",
              slots: Array.from({ length: 63 }, (_, i) =>
                i === 0 ? { name: "cobblestone", count: 1 } : null,
              ),
              inventoryStart: 27,
              inventoryEnd: 63,
            },
          } as unknown as PlayerBodyObservation;
        },
        () => true,
      );
    }
    await perform("open_window");
    expect(next()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 13.5 },
    });
    await perform("move_to");
    blocked = condition === "blocked";

    if (condition === "contact" || condition === "cancel") {
      const back = next();
      if (!back || back.op?.kind !== "move_to") throw Error("missing return");
      expect(back.op.position.x).toBe(0.5);
      let active = true;
      await room.supply(
        back,
        async () => {
          active = false;
          return null;
        },
        () => active,
        () => condition === "contact",
      );
      const after = next();
      if (condition === "contact") expect(after?.op).not.toEqual(back.op);
      else expect(after?.op).toEqual(back.op);
      return;
    }
    if (condition === "late") tick = 11300;
    if (condition === "expired" || condition === "no route") {
      if (condition === "expired") {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(Date.now() + 121000);
        onTestFinished(() => {
          clock.mockRestore();
        });
      }
      expect(next()?.op).toMatchObject({
        kind: "move_to",
        position: { x: 0.5 },
      });
      return;
    }
    expect(next()?.op).toMatchObject({
      kind: "move_to",
      position: { x: 26.5 },
    });
  },
);

it("uses a nearby trunk during a stalled return without dropping the repair or ignoring a lock", async () => {
  const { world, blocks, agent, store, state } = setup();
  const home = { x: 0, y: 76, z: 0 },
    p = { x: 3, y: 70, z: 0 },
    hole = { x: 6, y: 74, z: 1 };
  const s = state(),
    now = Date.now();
  s.landmarks = { home };
  s.repairs = [
    {
      item: "dirt",
      at: now,
      dimension: "overworld",
      position: hole,
      evidence: "design",
    },
  ];
  s.experience = {
    ...initialExperience("overworld", now),
    alarm: "日中の待機超過",
    repeats: 12,
    idle: now - 80000,
  };
  s.storageMemory = [
    { position: home, dimension: "overworld", at: now, stock: {}, space: {} },
  ];
  blocks.set(key(home), "chest");
  for (let x = 5; x <= 7; x++)
    for (let y = 73; y <= 75; y++)
      for (let z = 0; z <= 2; z++)
        if (key({ x, y, z }) !== key(hole))
          blocks.set(key({ x, y, z }), "dirt");
  blocks.set(key({ ...p, y: 69 }), "grass_block");
  blocks.set(key(p), "oak_log");
  blocks.set(key({ ...p, y: 71 }), "oak_leaves");
  const w = {
    ...world,
    baseChests: () => [home],
    trees: () => [p],
    context: () => ({
      ...world.context(),
      position: { x: 0.5, y: 70, z: 0.5 },
      stock: {
        dirt: 1,
        cooked_beef: 2,
        torch: 118,
        netherite_pickaxe: 1,
        netherite_sword: 1,
        netherite_axe: 1,
      },
    }),
  };
  for (let i = 0; i < 2; i++)
    recordWork(
      s,
      w,
      w.context(),
      { kind: "move_to", position: { x: 0.5, y: 76, z: 0.5 }, range: 2.8 },
      false,
      now,
    );
  const plan = () => {
    store.writeRoom(s);
    return new ControlRoom(store, w, agent).provision(view, () => false);
  };
  expect(plan()?.op).toEqual({ kind: "dig", position: p });
  expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(1);
  const active = new ControlRoom(store, w, agent);
  await active.supply(
    {
      phase: "帰還",
      returning: true,
      survey: home,
      op: { kind: "move_to", position: { x: 0.5, y: 76, z: 0.5 }, range: 2.8 },
    },
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 501);
  try {
    expect(active.provisionDue).toBe(true);
    expect(active.provision(view, () => false)?.op).toEqual({
      kind: "dig",
      position: p,
    });
  } finally {
    clock.mockRestore();
  }
  s.locks = ["dig"];
  expect(plan()?.timber).toBeUndefined();
  s.locks = [];
  s.repairs = [];
  expect(plan()?.op).toEqual({ kind: "dig", position: p });
  // A stocked workshop can be surrounded by a cleared area.
  p.x = 104;
  for (const [y, item] of [
    [69, "grass_block"],
    [70, "oak_log"],
    [71, "oak_leaves"],
  ] as const)
    blocks.set(key({ ...p, y }), item);
  expect(plan()?.timber).toEqual(p);
  p.x = 204;
  for (const [y, item] of [
    [69, "grass_block"],
    [70, "oak_log"],
    [71, "oak_leaves"],
  ] as const)
    blocks.set(key({ ...p, y }), item);
  expect(plan()?.timber).toBeUndefined();
  p.x = 3;
  s.repairs = [
    {
      item: "dirt",
      at: now,
      dimension: "overworld",
      position: { x: 1, y: 70, z: 1 },
      evidence: "design",
    },
  ];
  blocks.set(key({ x: 1, y: 69, z: 1 }), "dirt");
  expect(plan()?.op?.kind).toBe("place");
});

it("distinguishes a recorded trunk from the actual protected or repaired cell before digging", async () => {
  for (const kind of ["nearby", "reserved", "repair", "changed"]) {
    const { world, blocks, agent, store, state } = setup(),
      s = state();
    const root = { ...origin, x: 2 };
    blocks.set(key({ ...root, y: 69 }), "grass_block");
    blocks.set(key(root), "oak_log");
    blocks.set(key({ ...root, y: 71 }), "oak_leaves");
    const tree = timberStep(
      { ...world, trees: () => [root] },
      world.context(),
      "tree",
      () => true,
    );
    if (tree?.op?.kind !== "dig") throw Error("missing trunk");
    s.repairs = [
      {
        item: "dirt",
        at: Date.now(),
        dimension: "overworld",
        position: kind === "repair" ? root : { ...root, y: 72 },
        evidence: "design",
      },
    ];
    if (kind === "reserved")
      s.zones = [
        { a: root, b: root, dimension: "overworld", kind: "protect", id: 1 },
      ];
    if (kind === "changed") blocks.set(key(root), "oak_planks");
    store.writeRoom(s);
    const room = new ControlRoom(store, world, agent);
    let cut = false;
    await room.supply(
      tree,
      async (op, _p, _e, check) => {
        if (op.kind === "dig" && check?.()) {
          cut = true;
          blocks.delete(key(root));
        }
        return view;
      },
      () => true,
    );
    expect(cut, kind).toBe(kind === "nearby");
    expect(roomSchema.parse(store.readRoom()).repairs).toHaveLength(1);
  }
});

function nursery(variant: string) {
  const { world, store, agent, blocks } = setup();
  const dimension = "overworld";
  const root = { ...origin, x: 2 };
  const soil = { ...root, y: 69 };
  const stock = {
    birch_log: 4,
    bread: 8,
    stone_axe: 1,
    birch_sapling: variant === "missing" ? 0 : 2,
    oak_sapling: 2,
  };
  blocks.set(key(soil), "dirt");
  const registry = minecraftData("1.21.11");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const position = { ...origin };
  const w = {
    ...world,
    context: () => ({ ...world.context(), position, stock: { ...stock } }),
    recipe: survey.recipe.bind(survey),
  };
  if (variant === "protected")
    store.writeRoom(
      roomSchema.parse({
        zones: [{ id: 1, dimension, kind: "protect", a: root, b: root }],
      }),
    );
  if (variant === "path") blocks.set(key({ ...soil, x: 1 }), "dirt_path");
  if (variant === "roof") blocks.set(key({ ...root, y: 76 }), "stone");
  if (variant === "chest") blocks.set(key({ ...root, z: 1 }), "chest");
  if (variant === "grown") blocks.set(key(root), "birch_log");
  if (variant === "occupied") blocks.set(key(root), "birch_sapling");
  const room = new ControlRoom(store, w, agent);
  room.rememberCut(
    dimension,
    root,
    variant === "dark" ? "dark_oak_log" : "birch_log",
  );
  const resume = () => new ControlRoom(store, w, agent);
  return { room, root, stock, blocks, resume, store, position };
}

it.each([
  "protected",
  "path",
  "roof",
  "chest",
  "grown",
  "occupied",
  "missing",
  "dark",
])("continues making planks when planting is unsuitable (%s)", (variant) => {
  const { room } = nursery(variant);
  expect(room.provision(view, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "birch_planks",
  });
});

it("remembers the species across restarts and takes a late local drop before planting once", async () => {
  const { root, stock, blocks, resume, store } = nursery("missing");
  const room = resume();
  const drops = {
    ...view,
    perception: {
      ...view.perception,
      nearbyDroppedItems: {
        entities: ["oak_sapling", "birch_sapling"].map((name, id) => ({
          id: id + 1,
          distance: 2,
          position: { ...root, dimension: "overworld" },
          droppedItem: { name, count: 1 },
        })),
      },
    },
  } as unknown as PlayerBodyObservation;
  const take = room.provision(drops, () => false);
  expect(take?.op).toEqual({ kind: "collect_item", entityId: 2 });
  if (!take) throw Error();
  await room.supply(
    take,
    async () => {
      stock.birch_sapling = 2;
      return view;
    },
    () => true,
  );
  const plant = room.provision(view, () => false);
  expect(plant?.op).toMatchObject({
    kind: "place",
    item: "birch_sapling",
    position: root,
    face: "up",
  });
  if (!plant) throw Error();
  await room.supply(
    plant,
    async (_op, _phase, _expected, guard) => {
      expect(guard?.()).toBe(true);
      blocks.set(key(root), "birch_sapling");
      stock.birch_sapling--;
      return view;
    },
    () => true,
  );
  expect(roomSchema.parse(store.readRoom()).stumps).toEqual([]);
  blocks.delete(key(root));
  expect(resume().provision(view, () => false)?.op?.kind).toBe("craft");
});

it("checks the site at dispatch and yields to work after a failed placement", async () => {
  const { room, blocks, root, resume } = nursery("held");
  const next = () => room.provision(view, () => false);
  const plant = next();
  if (!plant) throw Error();
  expect(plant.op?.kind).toBe("place");
  blocks.set(key(root), "stone");
  const reject = vi.fn(async () => null);
  await room.supply(plant, reject, () => true);
  expect(reject).not.toHaveBeenCalled();
  blocks.delete(key(root));
  await room.supply(plant, reject, () => true);
  expect(reject).toHaveBeenCalledTimes(1);
  expect(resume().provision(view, () => false)?.op?.kind).toBe("craft");
});

it("steps off a harvested spot only once, even after a reconnect", async () => {
  const { room, root, position, blocks, resume } = nursery("held");
  Object.assign(position, { x: root.x + 0.5, z: root.z + 0.5 });
  blocks.set(key({ ...root, x: root.x - 1, y: root.y - 1 }), "dirt");
  const step = room.provision(view, () => false);
  expect(step?.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 0.5 },
  });
  if (!step) throw Error();
  await room.supply(
    step,
    async () => null,
    () => true,
  );
  expect(resume().provision(view, () => false)?.op?.kind).toBe("craft");
  position.x--;
  expect(resume().provision(view, () => false)?.op?.kind).toBe("place");
});

it("uses the side of the missed log for the one planting step without retrying pickup", async () => {
  const { room, root, position, blocks } = nursery("held");
  const upper = { ...root, y: root.y + 3 };
  const dimension = "overworld";
  blocks.set(key(upper), "birch_log");
  for (const dx of [-1, 1])
    blocks.set(key({ ...root, x: root.x + dx, y: root.y - 1 }), "grass_block");
  const cut = {
    dimension,
    root,
    log: "birch_log",
    logs: [upper],
    stump: false,
    scaffold: [],
  };
  await room.supply(
    {
      phase: "伐採",
      harvest: cut,
      expectedBlock: cut.log,
      op: { kind: "dig", position: upper },
    },
    async () => {
      blocks.delete(key(upper));
      return view;
    },
    () => true,
  );
  const observed = {
    ...view,
    perception: {
      ...view.perception,
      nearbyDroppedItems: {
        entities: [
          {
            id: 17,
            distance: 3,
            position: { ...root, dimension, x: 3.8, z: 0.5 },
            droppedItem: { name: "birch_log", count: 1 },
          },
        ],
      },
    },
  } as unknown as PlayerBodyObservation;
  const next = () => room.provision(observed, () => false);
  const pickup = next();
  expect(pickup?.op).toEqual({ kind: "collect_item", entityId: 17 });
  if (!pickup) throw Error();
  await room.supply(
    pickup,
    async () => null,
    () => true,
  );
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 800);
  onTestFinished(() => {
    clock.mockRestore();
  });
  Object.assign(position, { x: 2.5, z: 0.5 });
  const step = next();
  expect(step?.op).toMatchObject({
    kind: "move_to",
    position: { x: 3.5, y: 70, z: 0.5 },
  });
  if (!step) throw Error();
  const move = vi.fn(async () => view);
  await room.supply(step, move, () => true);
  expect(move).toHaveBeenCalledTimes(1);
});
