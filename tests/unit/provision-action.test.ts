import { expect, expectTypeOf, it } from "vitest";
import { kindOf, type Action } from "../../src/control/provision-action.js";
import { recordSelection } from "../../src/control/provision-selection.js";
import { DecisionChecks } from "../../src/control/decision.js";
import { initial } from "../../src/control/outcomes.js";
import { roomSchema } from "../../src/control/model.js";

const point = { x: 0, y: 70, z: 0 };
const phase = "test";
const probe = {
  pick: "stone_pickaxe",
  minimumDurability: 1,
  dimension: "overworld",
};
const dig = {
  phase,
  expectedBlock: "stone",
  op: { kind: "dig", position: point },
  probe,
} as const;
const travel = {
  phase,
  op: { kind: "move_to", position: point, range: 1 },
} as const;
const home = { ...travel, survey: point, returning: true } as const;
const storage = { position: point };
const take = { item: "torch", count: 1 };
const trip = { ...travel, storage, take };

it("excludes incomplete or conflicting candidates at compile time", () => {
  type Reject<T> = T extends Action ? false : true;
  expectTypeOf<
    Reject<Omit<typeof dig, "expectedBlock">>
  >().toEqualTypeOf<true>();
  expectTypeOf<
    Reject<
      Omit<typeof dig, "probe"> & { probe: Omit<typeof probe, "dimension"> }
    >
  >().toEqualTypeOf<true>();
  expectTypeOf<
    Reject<typeof travel & { probe: typeof probe }>
  >().toEqualTypeOf<true>();
  expectTypeOf<
    Reject<typeof trip & { deposit: typeof take }>
  >().toEqualTypeOf<true>();
  expectTypeOf<Reject<Omit<typeof trip, "storage">>>().toEqualTypeOf<true>();
  expectTypeOf<Reject<Omit<typeof home, "survey">>>().toEqualTypeOf<true>();
  expectTypeOf<Reject<Omit<typeof home, "returning">>>().toEqualTypeOf<true>();
  expectTypeOf<Reject<typeof home & typeof trip>>().toEqualTypeOf<true>();
});

it("keeps the existing operation and identity when classifying work", () => {
  const equipment = {
    phase,
    probe,
    op: { kind: "equip", item: probe.pick, destination: "hand" },
  } as const;
  const candidates: Action[] = [
    dig,
    equipment,
    home,
    trip,
    { ...travel, storage, deposit: take },
    travel,
  ];
  const snapshot = structuredClone(candidates);
  expect(candidates.map(kindOf)).toEqual([
    "probe",
    "probe",
    "survey",
    "storage",
    "storage",
    "ordinary",
  ]);
  expect(candidates).toEqual(snapshot);
});

it("counts selected side work once and resumes on a route, probe or traced transfer", () => {
  const prospect = { localWork: () => true, resumeAt: 2000 };
  for (const next of [home, dig, { ...trip, trace: { route: [], iron: [] } }]) {
    const state = roomSchema.parse({});
    const exp = initial("overworld", 1);
    const checks = new DecisionChecks();
    const choose = (action: Action) =>
      recordSelection(action, state, exp, "overworld", 10, prospect, checks);
    choose(trip);
    expect(exp.side).toMatchObject({ steps: 1, until: 2000 });
    choose(next);
    expect(exp.side).toBeUndefined();
    expect(checks.rows.map((r) => r.area)).toEqual(["割り込み", "復帰"]);
  }
});
