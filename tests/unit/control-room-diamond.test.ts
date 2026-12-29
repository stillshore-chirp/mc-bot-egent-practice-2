import { initial as initialExperience } from "../../src/control/outcomes.js";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import { Survey } from "../../src/minecraft/survey.js";
import { it, expect, vi, onTestFinished } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key, type Point } from "../../src/minecraft/survey.js";
import type {
  PlayerBodyObservation,
  PlayerOperation,
} from "../../src/minecraft/player-body.js";
import type { CompanionAgent } from "../../src/player/agent.js";
import {
  materialQuestion,
  step as missionStep,
} from "../../src/control/planning.js";
import {
  origin,
  target,
  view,
  setup,
  postRequest,
  answer,
  direction,
} from "./control-room-fixture.js";

async function swordOrder() {
  const env = setup(),
    registry = minecraftData("26.1");
  const survey = new Survey(() => ({ registry }) as unknown as Bot, "test");
  const stock: Record<string, number> = { stick: 1 };
  const c = env.world.context();
  Object.assign(env.world, {
    recipe: survey.recipe.bind(survey),
    context: () => ({ ...c, stock }),
  });
  env.blocks.set(key(target), "crafting_table");
  env.agent.status.mockReturnValue({ requests: 0 } as ReturnType<
    CompanionAgent["status"]
  >);
  await env.add({ kind: "supply", item: "diamond_sword", count: 1 });
  await env.run();
  const question = env.state().messages[0];
  if (!question?.job) throw Error();
  return { ...env, stock, question };
}

it("answers material questions against the recipe without creating a packing job, wakes after delivery", async () => {
  const { question, state, agent, send, stock, room } = await swordOrder();
  expect(question.text).toContain(materialQuestion("diamond"));
  agent.consult.mockResolvedValue({
    ...answer,
    question: false,
    proposal: { kind: "supply", item: "diamond_block", count: 1 },
    decision: { ...direction, action: "insert", other: question.job },
  });
  for (const text of [
    "材料はあと何個必要ですか？",
    "原料の必要数を確認したい",
    "続けて",
    "調達の手順を見直して",
  ]) {
    await send(postRequest(text, question.id));
    await vi.waitFor(() => expect(state().messages[0]?.from).toBe("bot"));
    expect(state().messages[0]?.text).toContain("ダイヤモンドがあと2個");
    expect(state().jobs).toHaveLength(1);
  }
  stock.diamond = 1;
  room.sample();
  expect(room.ready()).toBeUndefined();
  stock.diamond = 2;
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
  try {
    room.sample();
  } finally {
    time.mockRestore();
  }
  expect(room.ready()?.id).toBe(question.job);
  expect(state().messages.find((x) => x.id === question.id)?.resolved).toBe(
    true,
  );
});

it.each([true, false])(
  "only releases a proven circular chat dependency when the product can proceed (chat=%s)",
  async (chat) => {
    const { store, state, world, agent, stock, question, send, add, run } =
      await swordOrder();
    await send({ op: "message", id: question.id, action: "retry" });
    await add({ kind: "supply", item: "diamond_block", count: 1 });
    const child = state().jobs[0];
    if (!child) throw Error();
    await send({
      op: "arrange",
      action: "insert",
      id: child.id,
      other: question.job,
    });
    await run();
    const s = state();
    const old = s.messages.find((x) => x.id === question.id);
    if (!old) throw Error();
    old.text = "test ・ " + materialQuestion("diamond_block");
    if (chat)
      s.changes.unshift({
        at: Date.now(),
        text:
          "#" +
          String(child.id) +
          " 会話・#" +
          String(question.job) +
          "へ工程を挿入 ",
      });
    store.writeRoom(s);
    const reboot = new ControlRoom(store, world, agent);
    reboot.sample();
    expect(reboot.ready()).toBeUndefined();
    if (chat)
      expect(state().jobs.find((j) => j.id === question.job)?.phase).toContain(
        "ダイヤモンドがあと2個",
      );
    stock.diamond = 2;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
    try {
      reboot.sample();
    } finally {
      clock.mockRestore();
    }
    expect(reboot.ready()?.id).toBe(chat ? question.job : undefined);
    expect(state().jobs.find((j) => j.id === child.id)).toMatchObject({
      status: "waiting",
      intent: child.intent,
    });
    expect(state().messages.find((m) => m.job === child.id)?.resolved).toBe(
      false,
    );
  },
);

it("does not turn a delivered item into approval or bypass pause", async () => {
  const { state, store, world, agent, stock, question } = await swordOrder();
  for (const approval of [null, "review"]) {
    const s = state();
    const q = s.messages.find((m) => m.id === question.id);
    if (!q) throw Error();
    q.approval = approval;
    s.mode = approval ? "auto" : "pause";
    store.writeRoom(s);
    stock.diamond_sword = 1;
    const room = new ControlRoom(store, world, agent);
    room.sample();
    expect(room.ready()).toBeUndefined();
    expect(state().messages.find((m) => m.id === question.id)?.resolved).toBe(
      false,
    );
  }
});

it.each([
  "ready",
  "legacy",
  "absent",
  "denied",
  "locked",
  "stopped",
  "unrelated",
])(
  "uses an existing distant table for a supplied recipe (%s)",
  async (mode) => {
    const { store, world, agent, state, stock, blocks } = await swordOrder();
    const table = { ...origin, x: 18 };
    blocks.delete(key(target));
    Object.assign(stock, { diamond: 5, stick: 2 });
    Object.assign(world, { craftingTables: () => [table] });
    if (mode === "ready") blocks.set(key(table), "crafting_table");
    const initialRoom = new ControlRoom(store, world, agent);
    initialRoom.sample();
    const job = initialRoom.ready();
    if (!job) throw Error("recipe not ready");
    const exec = vi.fn(async (_op: unknown) => view);
    await initialRoom.run(job, view, exec, () => true);
    const travel = {
      kind: "move_to",
      position: { x: 18.5, y: origin.y, z: origin.z + 0.5 },
    };
    if (mode === "ready") {
      expect(exec.mock.calls[0]?.[0]).toMatchObject(travel);
      return;
    }
    const saved = state();
    const order = saved.jobs[0],
      q = saved.messages.find((m) => !m.resolved && m.topic === "question");
    if (!order || !q) throw Error("expected a material question");
    expect(order.phase).toMatch(/_(log|planks) が不足/u);
    if (mode !== "absent") blocks.set(key(table), "crafting_table");
    if (mode === "denied")
      saved.zones = [
        { id: 1, dimension: "overworld", kind: "deny", a: table, b: table },
      ];
    if (mode === "locked") saved.locks = ["move_to"];
    if (mode === "stopped") store.stop();
    if (mode === "unrelated") {
      order.phase = materialQuestion("coal");
      q.text = order.title + " ・ " + order.phase;
    }
    store.writeRoom(saved);
    const resumed = new ControlRoom(store, world, agent);
    resumed.sample();
    expect(state().messages.find((m) => m.id === q.id)?.resolved).toBe(
      mode === "legacy",
    );
    const next = resumed.ready();
    if (mode !== "legacy") {
      expect(next).toBeUndefined();
      return;
    }
    if (!next) throw Error("no table selected");
    await resumed.run(next, view, exec, () => true);
    expect(exec.mock.calls.at(-1)?.[0]).toMatchObject(travel);
  },
);

it.each([
  ["farmland", 69.9375],
  ["dirt_path", 69.9375],
  ["stone", 70],
] as const)(
  "resumes the mining order across the path beside %s after eating",
  async (ground, y) => {
    const { stock, world, room, blocks } = await swordOrder();
    const c = world.context();
    const position = { x: 0.5, y, z: 0.5 };
    blocks.delete(key(target));
    blocks.set(key({ x: 1, y: 70, z: 1 }), "crafting_table");
    blocks.set(key({ x: 0, y: 69, z: 0 }), ground);
    for (const x of [1, 2, 3]) blocks.set(key({ x, y: 69, z: 0 }), "stone");
    blocks.set(key({ x: 3, y: 70, z: 0 }), "stone");
    Object.assign(world, {
      visibleFloor: () => true,
      context: () => ({
        ...c,
        position,
        health: 11,
        food: 20,
        stock: { ...stock },
      }),
    });
    Object.assign(stock, { stick: 3, iron_ingot: 3 });
    room.sample();
    expect(room.provision(view, () => false)?.op).toMatchObject({
      kind: "craft",
      item: "iron_pickaxe",
    });
    Object.assign(stock, { iron_ingot: 0, stick: 1, iron_pickaxe: 1 });
    const hand = { name: "iron_pickaxe", durability: 250 };
    const equipped = {
      ...view,
      self: { ...view.self, position, equipment: { hand } },
    } as unknown as PlayerBodyObservation;
    const next = room.provision(equipped, () => false);
    expect(next?.miningJob).toBeDefined();
    expect(next?.op).toMatchObject({
      kind: "move_to",
      position: { x: 2.5, y: 70, z: 0.5 },
    });
  },
);

it("reserves working slots for a supplied mining order even after eating", async () => {
  const { world, stock, state, room, store, agent, blocks, question, add } =
    await swordOrder();
  const chest = { ...origin, x: -2 };
  blocks.set(key(chest), "chest");
  const ore = { x: 1, y: 71, z: 0 };
  blocks.set(key(ore), "diamond_ore");
  Object.assign(world, { baseChests: () => [chest], visibleFloor: () => true });
  Object.assign(stock, { bread: 8, iron_pickaxe: 1, netherite_boots: 5 });
  room.sample();
  const s = state();
  s.storageMemory = [
    {
      dimension: "overworld",
      position: chest,
      at: Date.now(),
      stock: {},
      space: { bow: 4 },
    },
  ];
  store.writeRoom(s);
  const plan = (size: number, diamond = false, durability = 120) => {
    const v = {
      ...view,
      self: {
        ...view.self,
        position: origin,
        equipment: { hand: { name: "iron_pickaxe", durability } },
        inventory: Array.from({ length: size }, (_, i) => ({
          slot: i + 9,
          name:
            i < 5
              ? "netherite_boots"
              : i === 5
                ? "iron_pickaxe"
                : i === 6
                  ? "bread"
                  : i === 7
                    ? "stick"
                    : i === 8 && diamond
                      ? "diamond"
                      : "saddle",
          count: i === 6 ? 8 : 1,
          ...(i === 5 ? { durability } : {}),
        })),
      },
      perception: {
        ...view.perception,
        blocks: [
          { name: "diamond_ore", position: { ...ore, dimension: "overworld" } },
        ],
      },
    } as unknown as PlayerBodyObservation;
    return new ControlRoom(store, world, agent).provision(v, () => false);
  };
  expect(plan(34)?.miningJob).toBe(question.job);
  expect(plan(36)?.deposit).toEqual({ item: "netherite_boots", count: 4 });
  expect(plan(35)?.deposit).toEqual({ item: "netherite_boots", count: 3 });
  // Away from storage, the last slot and the rest of a diamond stack
  // remain useful. Filling the same slot with a saddle must stop the cut.
  blocks.delete(key(chest));
  Object.assign(world, { baseChests: () => [] });
  expect(plan(35)?.op).toEqual({ kind: "dig", position: ore });
  expect(plan(36)?.miningJob).toBeUndefined();
  stock.diamond = 1;
  expect(plan(36, true)?.op).toEqual({ kind: "dig", position: ore });
  expect(plan(36, true, 0)?.miningJob).toBeUndefined();
  delete stock.diamond;
  blocks.set(key(chest), "chest");
  Object.assign(world, { baseChests: () => [chest] });
  await add(
    { kind: "supply", item: "netherite_boots", count: 2 },
    { when: "after", id: question.job },
    1,
  );
  store.writeRoom({ ...state(), storageMemory: s.storageMemory });
  expect(plan(36)?.deposit).toEqual({ item: "netherite_boots", count: 2 });
});

it("adopts an existing diamond shortage, preserves partial gains and resumes the same sword", async () => {
  const { world, stock, question, state, room, store, agent, blocks } =
    await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  });
  stock.iron_pickaxe = 1;
  const ore = { x: 1, y: 71, z: 0 };
  blocks.set(key(ore), "deepslate_diamond_ore");
  const seen = {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "iron_pickaxe", durability: 30 } },
    },
    perception: {
      ...view.perception,
      blocks: [
        {
          name: "deepslate_diamond_ore",
          position: { ...ore, dimension: "overworld" },
        },
      ],
    },
  } as unknown as PlayerBodyObservation;
  room.sample();
  expect(state().messages.find((m) => m.id === question.id)?.resolved).toBe(
    true,
  );
  expect(state().jobs[0]).toMatchObject({
    status: "queued",
    sourcingDiamond: true,
  });
  const active = new ControlRoom(store, world, agent);
  const choice = active.provision(seen, () => false);
  expect(choice?.miningJob).toBe(question.job);
  expect(choice?.op).toEqual({ kind: "dig", position: ore });
  if (!choice) throw Error();
  await active.supply(
    choice,
    async () => {
      blocks.delete(key(ore));
      return seen;
    },
    () => true,
  );
  expect(active.ready()).toBeUndefined();
  stock.diamond = 1;
  expect(active.ready()).toBeUndefined();
  stock.diamond = 2;
  const resumed = active.ready();
  expect(resumed?.id).toBe(question.job);
  if (!resumed) throw Error();
  expect(
    missionStep(state(), resumed, seen, world, world.context()).op?.kind,
  ).toBe("craft");
  await active.run(
    resumed,
    seen,
    async (op) => {
      expect(op).toMatchObject({ kind: "craft", item: "diamond_sword" });
      stock.diamond = 0;
      stock.diamond_sword = 1;
      return seen;
    },
    () => true,
  );
  expect(resumed.status).toBe("working");
  const verify = active.ready();
  expect(verify?.id).toBe(question.job);
  if (verify)
    await active.run(
      verify,
      seen,
      async () => seen,
      () => true,
    );
  expect(state().jobs).toHaveLength(1);
  expect(state().jobs[0]?.status).toBe("done");
});

it("supplies a new diamond order without a prompt and drops a stale dig after cancellation", async () => {
  const { add, run, world, blocks, state, room, send } = setup();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { iron_pickaxe: 1 },
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  });
  const hand = { name: "iron_pickaxe", durability: 20 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  const face = { x: 1, y: 71, z: 0 };
  blocks.set(key(face), "stone");
  await add({ kind: "supply", item: "diamond", count: 5 });
  await run();
  const job = state().jobs[0];
  if (!job) throw Error();
  expect(job.sourcingDiamond).toBe(true);
  expect(state().messages.some((m) => m.topic === "question")).toBe(false);
  const action = room.provision(equipped, () => false);
  expect(action?.op).toEqual({ kind: "dig", position: face });
  if (!action) throw Error();
  await send({
    op: "job",
    id: job.id,
    action: "cancel",
    priority: 50,
    deadline: null,
  });
  const execute = vi.fn(async () => equipped);
  await room.supply(action, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
});

it("keeps locked diamond mining out of automatic dispatch", async () => {
  const { world, room, send, state } = await swordOrder();
  Object.assign(world, { visibleFloor: () => true });
  await send({ op: "mode", mode: "auto", locks: ["dig"] });
  room.sample();
  expect(state().jobs[0]?.status).toBe("waiting");
  expect(
    state().messages.filter((m) => !m.resolved && m.topic === "question"),
  ).toHaveLength(1);
});

it("builds the first tools for a diamond order from local wood, then uses iron", async () => {
  const { stock, world, room, blocks } = await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({ ...c, stock: { ...stock } }),
  });
  Object.assign(stock, { stick: 0, birch_log: 5, birch_planks: 4 });
  room.sample();
  const action = () => room.provision(view, () => false)?.op;
  expect(action()).toMatchObject({ kind: "craft", item: "stick" });
  Object.assign(stock, { stick: 4, birch_planks: 2 });
  expect(action()).toMatchObject({ kind: "craft", item: "birch_planks" });
  Object.assign(stock, { birch_log: 4, birch_planks: 6 });
  expect(action()).toMatchObject({ kind: "craft", item: "wooden_pickaxe" });
  stock.cobblestone = 3;
  expect(action()).toMatchObject({ kind: "craft", item: "stone_pickaxe" });
  stock.iron_ingot = 3;
  expect(action()).toMatchObject({ kind: "craft", item: "iron_pickaxe" });
  blocks.delete(key(target));
  stock.birch_planks = 1;
  expect(action()).toMatchObject({ kind: "craft", item: "birch_planks" });
});

it("finishes a passage to a diamond vein and descends only on an observed landing", async () => {
  const { stock, world, room, blocks } = await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x: 0.5, y: 70, z: 0.5 },
    }),
  });
  stock.iron_pickaxe = 1;
  const hand = { name: "iron_pickaxe", durability: 20 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  const point = (y: number) => ({ x: 1, y, z: 0 });
  for (const y of [71, 70, 69, 68]) blocks.set(key(point(y)), "stone");
  room.sample();
  const action = () => room.provision(equipped, () => false)?.op;
  expect(action()).toEqual({ kind: "dig", position: point(71) });
  blocks.delete(key(point(71)));
  const ore = { x: 2, y: 71, z: 0 };
  blocks.set(key(ore), "diamond_ore");
  Object.assign(world, { diamondSites: () => [ore] });
  expect(action()).toEqual({ kind: "dig", position: point(70) });
  blocks.delete(key(point(70)));
  expect(action()).toEqual({ kind: "dig", position: ore });
  blocks.delete(key(ore));
  expect(action()).toEqual({ kind: "dig", position: point(69) });
  blocks.delete(key(point(69)));
  expect(action()).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 69, z: 0.5 },
  });
});

it("keeps a remote masonry receipt while a diamond request makes tools and smelts locally", async () => {
  const { stock, world, store, blocks, agent, room, state } =
    await swordOrder();
  const remote = { x: 12, y: 105, z: 0 },
    local = { x: 1, y: 70, z: 1 };
  blocks.set(key(remote), "furnace");
  blocks.set(key(local), "furnace");
  const prior = {
    ore: "cobblestone",
    position: remote,
    count: 6,
    check: 0,
    dimension: "overworld",
  };
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    ironSites: () => [remote, local],
    context: () => ({ ...c, stock: { ...stock } }),
  });
  Object.assign(stock, { stick: 0, birch_log: 5, birch_planks: 4 });
  room.sample();
  store.writeRoom({ ...state(), smelting: prior });
  const active = new ControlRoom(store, world, agent);
  blocks.set(key(origin), "water");
  blocks.set(key({ ...origin, y: 69 }), "stone");
  const wading = { ...view, self: { ...view.self, inWater: true } };
  expect(active.provision(wading, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "stick",
  });
  Object.assign(stock, { raw_iron: 3, stick: 4, birch_planks: 2 });
  const fire = active.provision(view, () => false);
  expect(fire).toMatchObject({
    furnace: local,
    input: { ore: "raw_iron", count: 3 },
  });
  if (!fire) throw Error();
  const slots: ({ name: string; count: number } | null)[] = [null, null, null];
  const execute = async (op: PlayerOperation) => {
    if (op.kind === "window_transfer") {
      if (op.direction === "inventory_to_window") {
        slots[op.item === "raw_iron" ? 0 : 1] = {
          name: op.item,
          count: op.count,
        };
        stock[op.item] = 0;
      } else {
        stock[op.item] = op.count;
        slots[3] = slots[2] ?? null;
        slots[2] = null;
      }
    }
    return {
      ...view,
      window: {
        type: "minecraft:furnace",
        id: 3,
        inventoryStart: 3,
        selectedItem: null,
        slots: [...slots],
      },
    } as unknown as PlayerBodyObservation;
  };
  await active.supply(fire, execute, () => true);
  const saved = state();
  expect(saved.deferredBatch).toEqual(prior);
  expect(saved.smelting?.ore).toBe("raw_iron");
  if (!saved.smelting) throw Error();
  saved.smelting.check = 0;
  store.writeRoom(saved);
  slots.splice(0, 3, null, null, { name: "iron_ingot", count: 3 });
  const resumed = new ControlRoom(store, world, agent);
  const take = resumed.provision(view, () => false);
  if (!take) throw Error();
  await resumed.supply(take, execute, () => true);
  expect(stock.iron_ingot).toBe(3);
  expect(state().smelting).toEqual(prior);
  expect(state().deferredBatch).toBeUndefined();
  expect(resumed.provision(view, () => false)?.op).toMatchObject({
    kind: "craft",
    item: "iron_pickaxe",
  });
});

it("bridges to an exposed diamond search face without trusting an unconfirmed placement", async () => {
  const { world, room, blocks, stock, store, agent } = await swordOrder();
  const c = world.context();
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x: 0.98, y: 70, z: 0.4 },
    }),
  });
  Object.assign(stock, { cobblestone: 9, stone_pickaxe: 1 });
  const hand = { name: "stone_pickaxe", durability: 80 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  const water = { x: 1, y: 69, z: 0 };
  blocks.set(key(water), "water");
  blocks.set(key({ ...water, x: 2 }), "stone");
  blocks.set(key(target), "stone");
  blocks.set(key({ ...target, y: 71 }), "stone");
  room.sample();
  const plan = () => room.provision(equipped, () => false);
  const first = plan();
  expect(first?.op).toMatchObject({
    kind: "place",
    position: water,
    item: "cobblestone",
  });
  if (!first) throw Error();
  expect(plan()?.op?.kind).toBe("place");
  blocks.set(key(water), "lava");
  const execute = vi.fn(async () => equipped);
  await room.supply(first, execute, () => true);
  expect(execute).not.toHaveBeenCalled();
  expect(plan()?.miningJob).toBeUndefined();
  blocks.set(key(water), "cobblestone");
  const resumed = new ControlRoom(store, world, agent);
  expect(resumed.provision(equipped, () => false)?.op).toMatchObject({
    kind: "move_to",
    position: { x: 1.5, y: 70, z: 0.5 },
  });
});

it("crosses open ground to a visible diamond search face, then cuts instead of circling", async () => {
  const { world, room, blocks, stock } = await swordOrder();
  const c = world.context();
  let x = 0.98;
  Object.assign(world, {
    visibleFloor: () => true,
    context: () => ({
      ...c,
      stock: { ...stock },
      position: { x, y: 70, z: 0.5 },
    }),
  });
  stock.stone_pickaxe = 1;
  const hand = { name: "stone_pickaxe", durability: 74 };
  const equipped = {
    ...view,
    self: { ...view.self, equipment: { hand } },
  } as unknown as PlayerBodyObservation;
  blocks.delete(key(target));
  for (let i = -1; i <= 8; i++)
    blocks.set(key({ x: i, y: 69, z: 0 }), "granite");
  const rock = { x: 8, y: 71, z: 0 };
  blocks.set(key(rock), "stone");
  blocks.set(key({ ...rock, y: 70 }), "stone");
  room.sample();
  const plan = () => room.provision(equipped, () => false)?.op;
  blocks.set(key({ x: 4, y: 69, z: 0 }), "lava");
  expect(plan()).not.toMatchObject({ kind: "move_to", position: { x: 7.5 } });
  blocks.set(key({ x: 4, y: 69, z: 0 }), "granite");
  expect(plan()).toMatchObject({
    kind: "move_to",
    position: { x: 7.5, y: 70, z: 0.5 },
  });
  x = 7.5;
  expect(plan()).toEqual({ kind: "dig", position: rock });
});

async function junction() {
  const { world, room, blocks, stock, store, agent, send, state } =
    await swordOrder();
  const c = world.context();
  stock.stone_pickaxe = 1;
  const equipped = {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "stone_pickaxe", durability: 74 } },
    },
  } as unknown as PlayerBodyObservation;
  let position = { x: -0.5, y: 16, z: 0.5 };
  const point = (x: number, z: number, y = 16) => ({ x, y, z });
  blocks.clear();
  for (const x of [-1, 0, 1]) blocks.set(key(point(x, 0, 15)), "stone");
  blocks.set(key(point(0, 1, 15)), "stone");
  const wall = point(0, 2, 17);
  blocks.set(key(wall), "stone");
  Object.assign(world, {
    visibleFloor: (p: Point) => p.z < 2 || position.z > 1,
    context: () => ({ ...c, stock: { ...stock }, position }),
  });
  room.sample();
  const plan = (stage: "selection" | "preview" = "selection") =>
    room.provision(equipped, () => false, stage);
  const walk = (p: Point) => {
    position = p;
  };
  const reload = () => {
    const other = new ControlRoom(store, world, agent);
    other.sample();
    return { other, next: () => other.provision(equipped, () => false) };
  };
  return {
    blocks,
    wall,
    point,
    plan,
    walk,
    room,
    equipped,
    world,
    reload,
    store,
    state,
    send,
  };
}

async function mineBeforeRefill(removed = true) {
  const env = await junction();
  const { point, blocks, plan, walk, room, equipped } = env;
  const face = point(0, 0, 17);
  blocks.set(key(face), "stone");
  const dig = plan();
  if (dig?.op?.kind !== "dig") throw Error("missing cut");
  await room.supply(
    dig,
    async () => {
      if (removed) blocks.delete(key(face));
      return equipped;
    },
    () => true,
  );
  // A workshop one storey above, with a tempting fresh rock wall.
  walk(point(20, 0, 42));
  blocks.set(key(point(20, 0, 41)), "stone");
  blocks.set(key(point(21, 0, 43)), "stone");
  return env;
}

it("rechecks a reloaded mine and remembers partial progress across restarts", async () => {
  const { point, walk, reload, blocks } = await mineBeforeRefill();
  const target = { kind: "move_to", position: point(-0.5, 0.5) };
  for (let i = 0; i < 2; i++) {
    walk(point(20, 0, 42));
    const { other, next } = reload();
    const trip = next();
    expect(trip?.op).toMatchObject(target);
    if (!trip) throw Error();
    await other.supply(
      trip,
      async () => {
        walk(point(1, 0, 18));
        return null;
      },
      () => true,
    );
  }
  blocks.set(key(point(2, 0, 19)), "stone");
  expect(reload().next()?.op).toEqual({
    kind: "dig",
    position: point(2, 0, 19),
  });
});

it.each(["cancel", "replace", "stopped", "lava"])(
  "does not reuse a stored mine after %s",
  async (mode) => {
    const { point, blocks, reload, send, store, state } =
      await mineBeforeRefill();
    const id = state().jobs[0]?.id;
    if (mode === "cancel")
      await send({
        op: "job",
        action: "cancel",
        id,
        priority: 50,
        deadline: null,
      });
    if (mode === "replace")
      await send({
        op: "arrange",
        action: "replace",
        id,
        intent: { kind: "supply", item: "diamond", count: 2 },
      });
    if (mode === "stopped") store.stop();
    if (mode === "lava") blocks.set(key(point(-1, 0)), "lava");
    const step = reload().next();
    expect(step?.op ?? {}).not.toMatchObject({
      kind: "move_to",
      position: point(-0.5, 0.5),
    });
    if (mode === "cancel" || mode === "replace")
      expect(state().jobs[0]).not.toHaveProperty("miningFace");
  },
);

it("uses a visited gallery once when an old save has no work face and the workshop has no exposed rock", async () => {
  const { point, blocks, walk, reload, store, state } = await junction();
  const s = state();
  s.experience = initialExperience("overworld", 1);
  s.experience.passage = {
    origin: point(-1, 0),
    dx: 1,
    dz: 0,
    walked: true,
    walkedTo: 1,
    at: 2,
  };
  store.writeRoom(s);
  walk(point(20, 0, 42));
  for (const x of [20, 21]) blocks.set(key(point(x, 0, 41)), "stone");
  const { other, next } = reload();
  const trip = next();
  expect(trip?.op).toMatchObject({
    kind: "move_to",
    position: point(0.5, 0.5),
  });
  if (!trip) throw Error();
  await other.supply(
    trip,
    async () => null,
    () => true,
  );
  expect(reload().next()?.op).toMatchObject({
    kind: "move_to",
    position: point(21.5, 0.5, 42),
  });
});

it.each(["pass", "wall", "zone", "gap"])(
  "walks past repairs without changing the site or crossing exclusions (%s)",
  async (mode) => {
    const { point, walk, blocks, store, state, reload } = await junction();
    const s = state();
    walk(point(20, 0, 42));
    const next = point(21, 0, 42);
    const tread = point(21, 0, 41);
    if (mode !== "gap") blocks.set(key(tread), "stone");
    if (mode === "wall") blocks.set(key(next), "stone");
    s.repairs = [
      {
        dimension: "overworld",
        item: "stone",
        position: point(22, 0, 41),
        evidence: "design",
        at: Date.now(),
      },
    ];
    if (mode === "zone")
      s.zones = [
        { id: 1, kind: "deny", dimension: "overworld", a: next, b: next },
      ];
    store.writeRoom(s);
    const step = reload().next();
    if (mode === "pass") {
      expect(step?.op).toMatchObject({
        kind: "move_to",
        position: point(21.5, 0.5, 42),
      });
      expect(step?.miningJob).toBe(s.jobs[0]?.id);
    } else expect(step?.miningJob).toBeUndefined();
  },
);

it.each(["lost", "blocked", "local", "unwalked", "same", "arrive"])(
  "uses a distinct gallery entrance once after exhausting a deeper return (%s)",
  async (mode) => {
    const { point, walk, blocks, store, state, reload, equipped } =
      await junction();
    const s = state();
    const job = s.jobs[0];
    if (!job) throw Error();
    const entrance = point(-1, 0);
    job.miningFace = {
      stance: mode === "same" ? entrance : point(214, 0, -54),
      route: "spent",
    };
    s.experience = initialExperience("overworld", 1);
    s.experience.passage = {
      origin: entrance,
      dx: 1,
      dz: 0,
      walked: true,
      ...(mode === "unwalked" ? {} : { walkedTo: 1 }),
      at: 2,
    };
    store.writeRoom(s);
    walk(point(20, 0, 42));
    for (const x of [20, 21]) blocks.set(key(point(x, 0, 41)), "stone");
    const local = point(21, 0, 43);
    if (mode === "blocked") blocks.set(key(entrance), "lava");
    if (mode === "local") blocks.set(key(local), "stone");
    const { other, next } = reload();
    const trip = next();
    const corridor = { kind: "move_to", position: point(21.5, 0.5, 42) };
    if (mode === "local") {
      expect(trip?.op).toEqual({ kind: "dig", position: local });
      return;
    }
    if (!["lost", "arrive"].includes(mode)) {
      expect(trip?.op).toMatchObject(corridor);
      return;
    }
    expect(trip?.op).toMatchObject({
      kind: "move_to",
      position: point(-0.5, 0.5),
    });
    if (!trip) throw Error();
    await other.supply(
      trip,
      async () => {
        if (mode === "lost") return null;
        walk(point(-0.5, 0.5));
        return equipped;
      },
      () => true,
    );
    if (mode === "lost") {
      expect(reload().next()?.op).toMatchObject(corridor);
    } else {
      const face = point(0, 0, 17);
      blocks.set(key(face), "stone");
      expect(reload().next()?.op).toMatchObject({
        kind: "dig",
        position: face,
      });
    }
  },
);

it.each(["near", "level", "above", "fresh", "spent", "blocked"])(
  "resumes from the deeper walked gallery with a workshop cut (%s)",
  async (mode) => {
    const { point, walk, blocks, store, state, reload } = await junction();
    const s = state();
    const job = s.jobs[0];
    if (!job) throw Error();
    job.miningFace = {
      stance: point(15, 0, mode === "level" ? 42 : mode === "above" ? 43 : 40),
      ...(mode === "spent" ? { route: "spent" as const } : {}),
    };
    s.experience = initialExperience("overworld", 1);
    s.experience.passage = {
      origin: point(-1, 0),
      dx: 1,
      dz: 0,
      walked: true,
      walkedTo: 1,
      at: 2,
    };
    store.writeRoom(s);
    walk(point(20, 0, 42));
    for (const x of [20, 21]) blocks.set(key(point(x, 0, 41)), "stone");
    if (mode === "fresh") blocks.set(key(point(21, 0, 43)), "stone");
    if (mode === "blocked") blocks.set(key(point(0, 0)), "lava");
    const { other, next } = reload();
    const action = next();
    if (mode === "fresh") {
      expect(action?.op).toEqual({ kind: "dig", position: point(21, 0, 43) });
      return;
    }
    const corridor = { kind: "move_to", position: point(21.5, 0.5, 42) };
    if (mode === "blocked" || mode === "spent") {
      expect(action?.op).toMatchObject(corridor);
      return;
    }
    expect(action?.op).toMatchObject({
      kind: "move_to",
      position: point(0.5, 0.5),
    });
    if (!action) throw Error();
    await other.supply(
      action,
      async () => null,
      () => true,
    );
    expect(reload().next()?.op).toMatchObject(corridor);
  },
);

it.each(["arrive", "blocked", "lost"])(
  "uses an intermediate mine after a failed direct return (%s)",
  async (mode) => {
    const { point, walk, reload, blocks, state, store, equipped } =
      await mineBeforeRefill();
    const s = state();
    const landing = point(6, 0, 27);
    blocks.set(key(point(6, 0, 26)), "stone");
    s.experience = initialExperience("overworld", 1);
    s.experience.passage = {
      origin: landing,
      dx: 1,
      dz: 0,
      walked: true,
      at: 2,
    };
    store.writeRoom(s);
    const { other, next } = reload();
    const trip = next();
    if (trip?.op?.kind !== "move_to") throw Error("expected return");
    expect(trip.op.position.y).toBe(16);
    await other.supply(
      trip,
      async () => null,
      () => true,
    );
    if (mode === "blocked") blocks.set(key(landing), "lava");
    const again = reload();
    const via = again.next();
    if (mode === "blocked") {
      expect(via?.op).toMatchObject({
        kind: "dig",
        position: point(21, 0, 43),
      });
      return;
    }
    expect(via?.op).toMatchObject({
      kind: "move_to",
      position: point(6.5, 0.5, 27),
    });
    if (!via) throw Error();
    await again.other.supply(
      via,
      async () => {
        if (mode === "lost") return null;
        walk(landing);
        return equipped;
      },
      () => true,
    );
    if (mode === "lost") {
      expect(reload().next()?.op).toMatchObject({
        kind: "dig",
        position: point(21, 0, 43),
      });
      return;
    }
    const last = reload();
    const finish = last.next();
    expect(finish?.op).toEqual(trip.op);
    if (!finish) throw Error();
    await last.other.supply(
      finish,
      async () => {
        walk(point(-0.5, 0.5));
        return equipped;
      },
      () => true,
    );
    blocks.set(key(point(0, 0)), "stone");
    expect(last.next()?.op).toEqual({ kind: "dig", position: point(0, 0) });
  },
);

it("returns from a workshop to the last confirmed diamond work face, but not twice after a failed walk", async () => {
  const { point, plan, room } = await mineBeforeRefill();
  const target = { kind: "move_to", position: point(-0.5, 0.5) };
  expect(plan("preview")?.op).toMatchObject(target);
  const trip = plan();
  expect(trip?.op).toMatchObject(target);
  if (!trip) throw Error();
  await room.supply(
    trip,
    async () => null,
    () => true,
  );
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  try {
    expect(plan()?.op).toEqual({ kind: "dig", position: point(21, 0, 43) });
  } finally {
    time.mockRestore();
  }
});

it("continues a partial descent only while it closes the remaining distance", async () => {
  const { point, plan, room, walk, blocks } = await mineBeforeRefill();
  const trip = plan();
  if (trip?.op?.kind !== "move_to") throw Error("missing first leg");
  await room.supply(
    trip,
    async () => {
      walk(point(1, 0, 18));
      return null;
    },
    () => true,
  );
  const second = plan();
  expect(second?.op).toEqual(trip.op);
  if (!second) throw Error();
  // Another interruption takes us back upstairs. Descending to the
  // same intermediate landing must not renew the route forever.
  walk(point(20, 0, 42));
  await room.supply(
    second,
    async () => {
      walk(point(1, 0, 18));
      return null;
    },
    () => true,
  );
  blocks.set(key(point(2, 0, 19)), "stone");
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  try {
    expect(plan()?.op).toEqual({ kind: "dig", position: point(2, 0, 19) });
  } finally {
    time.mockRestore();
  }
});

it("resumes cutting after returning from the workshop", async () => {
  const { point, plan, room, blocks, walk, equipped } =
    await mineBeforeRefill();
  const trip = plan();
  if (trip?.op?.kind !== "move_to") throw Error("lost work face");
  const dest = trip.op.position;
  await room.supply(
    trip,
    async () => {
      walk(dest);
      return equipped;
    },
    () => true,
  );
  blocks.set(key(point(0, 0)), "stone");
  expect(plan()?.op).toEqual({ kind: "dig", position: point(0, 0) });
});

it.each(["blocked", "unconfirmed", "visible ore"])(
  "rechecks a diamond return hint: %s",
  async (mode) => {
    const { point, plan, blocks, world } = await mineBeforeRefill(
      mode !== "unconfirmed",
    );
    if (mode === "blocked") blocks.set(key(point(-1, 0)), "lava");
    if (mode === "visible ore") {
      blocks.set(key(point(21, 0, 43)), "iron_ore");
      Object.assign(world, { ironSites: () => [point(21, 0, 43)] });
    }
    expect(plan()?.op).toEqual({ kind: "dig", position: point(21, 0, 43) });
  },
);

it("leaves a spent diamond passage through the side branch after a successful retreat", async () => {
  const { blocks, wall, point, plan, walk } = await junction();
  const first = point(0, 0, 17);
  blocks.set(key(first), "stone");
  expect(plan()?.op).toEqual({ kind: "dig", position: first });
  blocks.delete(key(first));
  const steps: string[] = [];
  for (let i = 0; i < 9; i++) {
    const next = plan();
    if (next?.op?.kind === "dig") {
      expect(next.op.position).toEqual(wall);
      expect(steps).toContain("0,16,1");
      return;
    }
    if (next?.op?.kind !== "move_to") throw Error("lost order");
    const p = next.op.position;
    steps.push(key({ x: Math.floor(p.x), y: p.y, z: Math.floor(p.z) }));
    walk(p);
  }
  throw Error("cyclic walk " + steps.join(" / "));
});

it("does not renew an exhausted diamond search by moving between the same three tiles", async () => {
  const { blocks, point, plan, walk } = await junction();
  blocks.delete(key(point(0, 1, 15)));
  for (let i = 0; i < 7; i++) {
    const action = plan();
    if (!action?.miningJob) return;
    if (action.op?.kind !== "move_to") throw Error("unexpected action");
    walk(action.op.position);
  }
  throw Error("no remaining branch");
});

it("does not consume a diamond search branch on preview or a move without arrival", async () => {
  const { plan, walk, point, blocks } = await junction();
  walk(point(0, 0));
  plan("preview");
  walk(point(-1, 0));
  const expected = { kind: "move_to", position: { x: 0.5, y: 16, z: 0.5 } };
  expect(plan()?.op).toMatchObject(expected);
  expect(plan()?.op).toMatchObject(expected);
  walk(expected.position);
  const opened = point(-1, 0, 17);
  blocks.set(key(opened), "stone");
  expect(plan()?.op).toEqual({ kind: "dig", position: opened });
});

it("keeps a hungry miner on the food route after a retreat leg and restores the order after recovery", async () => {
  const { store, state, world, agent, stock, blocks } = await swordOrder();
  const s = state();
  const anchor = { x: 0, y: 69, z: 0 };
  s.landmarks = { home: origin };
  s.garden = {
    dimension: "overworld",
    anchor,
    plots: [0, 1, 2, 3].map((x) => ({ ...anchor, x })),
  };
  store.writeRoom(s);
  stock.stone_pickaxe = 1;
  const context = world.context();
  let position = { x: 0.5, y: 16, z: 46.5 },
    health = 1,
    food = 0;
  const crop = { ...origin };
  const rock = { x: 1, y: 71, z: 1 };
  const w = {
    ...world,
    context: () => ({
      ...context,
      stock,
      position,
      health,
      food,
      tick: health < 12 ? 15000 : 100,
    }),
    beds: () => [
      {
        head: target,
        foot: { ...target, x: 3 },
        indoor: true,
        occupied: false,
        unsafe: false,
      },
    ],
    cropAge: () => 7,
    foodCrops: () => (position.y === 70 && blocks.has(key(crop)) ? [crop] : []),
    visibleFloor: () => true,
  };
  for (let z = 0; z <= 47; z++) blocks.set(key({ x: 0, y: 15, z }), "stone");
  blocks.set(key({ x: 0, y: 17, z: 47 }), "stone");
  const room = new ControlRoom(store, w, agent);
  const plan = () =>
    room.provision(
      {
        ...view,
        self: {
          ...view.self,
          equipment: { hand: { name: "stone_pickaxe", durability: 55 } },
        },
      } as unknown as PlayerBodyObservation,
      () => false,
    );
  room.sample();
  for (const z of [46.5, 22.5]) {
    position.z = z;
    const step = plan();
    expect(step?.miningJob).toBeUndefined();
    expect(step?.op?.kind).toBe("move_to");
    if (step?.op?.kind === "move_to")
      expect(step.op.position.z).toBeLessThan(z);
  }
  position = { x: 0.5, y: 70, z: 1.5 };
  blocks.set(key(crop), "wheat");
  blocks.set(key(anchor), "farmland");
  blocks.set(key(rock), "stone");
  expect(plan()?.op).toMatchObject({ kind: "dig", position: crop });
  blocks.delete(key(crop));
  stock.wheat = 3;
  expect(plan()?.op).toMatchObject({ kind: "craft", item: "bread" });
  delete stock.wheat;
  health = 17;
  food = 20;
  expect(plan()?.miningJob).toBeDefined();
});

it("does not travel back to a furnace that failed to open and selects the next available furnace", async () => {
  const { world, stock, blocks, room } = await swordOrder();
  const first = { x: 2, y: 70, z: 1 },
    other = { x: 2, y: 70, z: -1 };
  const c = world.context();
  let position = origin;
  for (const p of [first, other]) blocks.set(key(p), "furnace");
  Object.assign(stock, { raw_iron: 3, birch_planks: 3, stone_pickaxe: 1 });
  Object.assign(world, {
    visibleFloor: () => true,
    ironSites: () => [first, other],
    context: () => ({ ...c, position, stock }),
  });
  room.sample();
  const next = () => room.provision(view, () => false);
  const attempt = next();
  expect(attempt).toMatchObject({
    furnace: first,
    op: { kind: "open_window" },
  });
  if (!attempt) throw Error();
  await room.supply(
    attempt,
    async () => null,
    () => true,
  );
  position = { x: 9, y: 70, z: 0 };
  const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  onTestFinished(() => {
    time.mockRestore();
  });
  expect(next()).toMatchObject({ furnace: other, op: { kind: "move_to" } });
  position = origin;
  expect(next()).toMatchObject({ furnace: other, op: { kind: "open_window" } });
});

it("uses a torch beside a blocked furnace as standing space without breaking it", async () => {
  const { world, stock, blocks, room } = await swordOrder();
  const furnace = { x: 2, y: 70, z: 1 },
    stand = { ...furnace, x: 3 };
  blocks.set(key(furnace), "furnace");
  blocks.set(key(stand), "torch");
  blocks.set(key({ ...stand, y: 69 }), "stone");
  Object.assign(stock, { raw_iron: 3, birch_planks: 3, stone_pickaxe: 1 });
  Object.assign(world, {
    visibleFloor: () => true,
    ironSites: () => [furnace],
  });
  room.sample();
  const step = room.provision(view, () => false);
  if (!step) throw Error();
  const ops: PlayerOperation[] = [];
  await room.supply(
    step,
    async (op) => {
      ops.push(op);
      return op.kind === "move_to" ? view : null;
    },
    () => true,
  );
  expect(ops.map((v) => v.kind)).toEqual([
    "open_window",
    "move_to",
    "open_window",
  ]);
  expect(ops[1]).toMatchObject({ position: { x: 3.5, y: 70, z: 1.5 } });
  expect(blocks.get(key(stand))).toBe("torch");
});

it.each(["stone", "air", "chest", "descent", "existing"])(
  "keeps three shared cells across fresh diamond tunnel steps (%s)",
  async (mode) => {
    const { walk, plan, blocks, point } = await junction();
    const y = mode === "descent" ? 24 : 16;
    walk(point(-1, 0, y));
    for (const h of [y - 1, y - 2]) blocks.set(key(point(0, 0, h)), "stone");
    const high = point(0, 0, y + 2);
    blocks.set(
      key(high),
      mode === "chest" ? "chest" : mode === "air" ? "air" : "stone",
    );
    if (mode !== "existing") {
      for (const h of [y + 1, y]) blocks.set(key(point(0, 0, h)), "stone");
      for (const h of [y + 1, y]) {
        const p = point(0, 0, h);
        expect(plan()?.op).toEqual({ kind: "dig", position: p });
        blocks.delete(key(p));
      }
    }
    if (mode === "stone" || mode === "descent") {
      expect(plan()?.op).toEqual({ kind: "dig", position: high });
      blocks.delete(key(high));
    }
    if (mode === "descent") {
      const p = point(0, 0, y - 1);
      expect(plan()?.op).toEqual({ kind: "dig", position: p });
      blocks.delete(key(p));
    }
    expect(plan()?.op).toMatchObject({
      kind: "move_to",
      position: point(0.5, 0.5, mode === "descent" ? y - 1 : y),
    });
  },
);
