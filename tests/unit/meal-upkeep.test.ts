import { expect, it } from "vitest";
import {
  MealUpkeep,
  canUseRottenFleshLastResort,
} from "../../src/player/meal-upkeep.js";
import {
  FakeBody,
  foodItem,
  freshStore,
  hostileEntity,
  makeNearbyHostiles,
  makeObservation,
} from "./runtime-fixture.js";

function fixture() {
  const body = new FakeBody(freshStore().store);
  body.foodNames.add("rotten_flesh");
  body.foodNames.add("bread");
  const meals = new MealUpkeep(body, "owner");
  const inventory = [foodItem("rotten_flesh", 9)];
  return { body, meals, inventory };
}

it.each([
  [0, 1, "check-reserve", true],
  [6, 11, "check-reserve", true],
  [6, 12, "provision", true],
  [7, 12, "provision", false],
  [7, 11, "check-reserve", true],
  [17, 11, "check-reserve", true],
  [18, 11, "provision", false],
  [20, 11, "provision", false],
] as const)(
  "separates the supply handoff and emergency eligibility at food %i health %i",
  (food, health, priority, reserve) => {
    const { meals, inventory, body } = fixture();
    const observation = makeObservation({ health, food, inventory });
    expect(meals.priority(observation, { permits: () => true })).toBe(priority);
    expect(meals.priority(observation, { permits: () => false })).toBe(
      "provision",
    );
    expect(canUseRottenFleshLastResort(observation)).toBe(reserve);
    expect(body.executed).toEqual([]);
  },
);

it("reopens a failed search only on new evidence and gives ordinary food priority", () => {
  const { meals, inventory } = fixture();
  const view = makeObservation({ health: 12, food: 15, inventory });
  const room = { permits: () => true };
  const failed = meals.inspect(view).fingerprint;
  meals.failed(failed);
  expect(meals.skip(meals.inspect(view).fingerprint)).toBe(true);
  const hurt = makeObservation({ health: 11, food: 15, inventory });
  expect(meals.skip(meals.inspect(hurt).fingerprint)).toBe(false);
  expect(meals.priority(hurt, room)).toBe("check-reserve");
  const supplied = makeObservation({
    health: 11,
    food: 15,
    inventory: [...inventory, foodItem("bread", 10)],
  });
  expect(meals.priority(supplied, room)).toBe("eat");
  const { edibleItems } = meals.inspect(supplied);
  expect(edibleItems.map((i) => i.name)).toEqual(["bread"]);
  expect(meals.consumption(supplied, edibleItems).operation).toEqual({
    kind: "consume",
  });
});

it.each([
  "recovered",
  "hurt",
  "danger",
  "hungry",
  "timeout",
  "failed",
  "water",
  "fire",
])("releases the idle meal recovery check on %s", (mode) => {
  const { meals, inventory } = fixture();
  const before = makeObservation({ health: 6, food: 15, inventory });
  const after = makeObservation({ health: 6, food: 19 });
  const now = Date.now();
  expect(meals.recovering(before, now)).toBe(false);
  meals.confirm(
    before,
    after,
    15,
    inventory,
    mode !== "failed",
    () => true,
    () => false,
  );
  expect(meals.recovering(after, now + 2000)).toBe(mode !== "failed");
  const healing = makeObservation({ health: 7, food: 19 });
  expect(meals.recovering(healing, now + 4500)).toBe(mode !== "failed");
  expect(meals.recovering(healing, now + 6500)).toBe(mode !== "failed");
  const next = makeObservation({
    health: mode === "recovered" ? 12 : mode === "hurt" ? 5 : 7,
    food: mode === "hungry" ? 17 : 19,
    onFire: mode === "fire",
    ...(mode === "danger"
      ? { nearbyHostiles: makeNearbyHostiles([hostileEntity(8, 3)]) }
      : {}),
  });
  const latest =
    mode === "water"
      ? { ...next, self: { ...next.self, inWater: true } }
      : next;
  expect(
    meals.recovering(latest, now + (mode === "timeout" ? 11000 : 7000)),
  ).toBe(false);
  expect(meals.recovering(healing, now + 11500)).toBe(false);
});

it.each([
  ["zombie", 9.87, "check-reserve", 13],
  ["zombie", 4.5, "provision", 13],
  ["creeper", 8, "provision", 13],
  ["skeleton", 10, "provision", 13],
  ["zombie", 9.87, "check-reserve", 0],
  ["zombie", 4.5, "provision", 0],
  ["skeleton", 10, "provision", 6],
] as const)(
  "rechecks emergency food with %s at %s blocks (%s at food %s)",
  (name, distance, priority, food) => {
    const { meals, inventory } = fixture();
    const v = makeObservation({
      health: 6,
      food,
      inventory,
      nearbyHostiles: makeNearbyHostiles([
        { ...hostileEntity(4, distance), name },
      ]),
    });
    expect(meals.priority(v, { permits: () => true })).toBe(priority);
    expect(meals.priority(v, { permits: () => false })).toBe("provision");
  },
);
