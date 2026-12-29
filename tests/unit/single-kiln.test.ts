import { expect, it } from "vitest";
import { reservedByJob, reservedSite } from "../../src/control/homestead.js";
import { roomSchema, type Job } from "../../src/control/model.js";
import { heat, smelt } from "../../src/control/smelting.js";
import { origin, target, view } from "./control-room-fixture.js";

const context = {
  dimension: "overworld" as const,
  position: origin,
  stock: { raw_iron: 8, coal: 1 },
  day: 1,
  tick: 100,
  away: true,
  health: 20,
  food: 20,
  rain: false,
};
const world = {
  context: () => context,
  block: () => "furnace",
  recipe: () => undefined,
};
const reservation: Job = {
  id: 1,
  title: "Clear workshop",
  dimension: context.dimension,
  intent: { kind: "clear", a: target, b: target },
  priority: 50,
  schedule: { when: "now" },
  deadline: null,
  goal: "",
  status: "queued",
  next: 0,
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
};

function kiln(output?: number) {
  const slots = Array.from({ length: 39 }, (_, slot) =>
    slot === output
      ? {
          slot,
          itemId: 1,
          name: "iron_ingot",
          count: 8,
          metadata: 0,
          durability: null,
          maxDurability: null,
          customName: null,
          enchantments: [],
        }
      : null,
  );
  return {
    ...view,
    window: {
      id: 1,
      type: "minecraft:furnace",
      title: "Furnace",
      inventoryStart: 3,
      inventoryEnd: 39,
      selectedItem: null,
      slots,
    },
  };
}

it.each(["before", "during"])(
  "single kiln reservation %s opening prevents both fuel and ore transfers",
  async (when) => {
    const state = roomSchema.parse({});
    if (when === "before") state.jobs.push(reservation);
    const ops: string[] = [];
    const ok = await smelt(
      state,
      world,
      heat(context, target, {
        ore: "raw_iron",
        count: 8,
        fuel: "coal",
        units: 1,
      }),
      async (op) => {
        ops.push(op.kind);
        if (op.kind === "open_window" && when === "during")
          state.jobs.push(reservation);
        return kiln();
      },
      () => true,
    );
    expect(ok).toBe(false);
    expect(ops).not.toContain("window_transfer");
    expect(ops).toEqual(
      when === "during" ? ["open_window", "window_close"] : [],
    );
    expect(state.smelting).toBeUndefined();
  },
);

it("single kiln reservation allows our batch to be collected", async () => {
  const state = roomSchema.parse({
    jobs: [reservation],
    smelting: {
      position: target,
      dimension: context.dimension,
      ore: "raw_iron",
      count: 8,
      check: 0,
    },
  });
  const ops: string[] = [];
  const ok = await smelt(
    state,
    world,
    heat(context, target),
    async (op) => {
      ops.push(op.kind);
      if (op.kind !== "window_transfer") return kiln(2);
      expect(op).toMatchObject({
        direction: "window_to_inventory",
        item: "iron_ingot",
        count: 8,
      });
      return kiln(3);
    },
    () => true,
  );
  expect(ok).toBe(true);
  expect(ops).toEqual(["open_window", "window_transfer", "window_close"]);
  expect(state.smelting).toBeUndefined();
});

it("single kiln reservation does not claim an entire potential farm or designated facility", () => {
  const state = roomSchema.parse({
    jobs: [
      {
        ...reservation,
        intent: {
          kind: "farm",
          crop: "wheat",
          target: null,
          count: 4,
          finish: "harvest",
          store: false,
        },
      },
    ],
    zones: [
      {
        id: 1,
        dimension: context.dimension,
        kind: "facility",
        a: target,
        b: target,
      },
    ],
  });
  expect(reservedSite(state, context.dimension, origin)).toBe(true);
  expect(reservedByJob(state, context.dimension, origin, "kiln")).toBe(false);
  expect(reservedByJob(state, context.dimension, target, "kiln")).toBe(false);
});

it.each(["sand", "birch_log", "raw_iron"])(
  "single kiln reservation while fueling keeps the %s in inventory",
  async (ore) => {
    const state = roomSchema.parse({});
    const transfers: string[] = [];
    const ok = await smelt(
      state,
      world,
      heat(context, target, { ore, count: 1, fuel: "coal", units: 1 }),
      async (op) => {
        if (op.kind !== "window_transfer") return kiln();
        transfers.push(op.item);
        state.jobs.push(reservation);
        const result = kiln(1);
        const fuel = result.window.slots[1];
        if (!fuel) throw Error("missing fuel");
        fuel.name = "coal";
        fuel.count = 1;
        return result;
      },
      () => true,
    );
    expect(ok).toBe(false);
    expect(transfers).toEqual(["coal"]);
    expect(state.smelting).toBeUndefined();
  },
);
