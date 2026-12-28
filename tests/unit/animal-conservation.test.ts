import { expect, it } from "vitest";
import type { Bot } from "mineflayer";
import type { Entity } from "prismarine-entity";
import {
  animalInfo,
  fleece,
  conserve,
  hasMeal,
} from "../../src/decision/animal-conservation.js";
import type {
  BodyVisibleEntity,
  PlayerBodyObservation,
} from "../../src/minecraft/player-body-observation.js";

const cow = (
  id: number,
  age: "adult" | "young" | "unknown" = "adult",
): BodyVisibleEntity => ({
  name: "cow",
  id,
  isPlayer: false,
  position: { x: id, y: 64, z: 0, dimension: "overworld" },
  kind: "mob",
  category: null,
  health: 10,
  distance: id,
  animal: { value: "搾乳と繁殖", age, kept: false },
});
const wild = { managed: false, stores: "empty" } as const;
const view = (
  entities = [cow(2), cow(3), cow(4)],
  food = 3,
  inventory: unknown[] = [],
  drops: unknown[] = [],
) =>
  ({
    self: { inventory, food, equipment: {} },
    perception: {
      entities,
      blocks: [],
      nearbyDroppedItems: { entities: drops },
    },
  }) as unknown as PlayerBodyObservation;
it("counts only nearby independent adult stock and keeps a breeding reserve", () => {
  expect(conserve(view([]), cow(1), wild)).toContain("繁殖");
  expect(conserve(view([cow(2), cow(3), cow(31)]), cow(1), wild)).toContain(
    "繁殖",
  );
  expect(
    conserve(view([cow(2), cow(3), cow(4, "young")]), cow(1), wild),
  ).toContain("幼体");
  expect(conserve(view(), cow(1, "unknown"), wild)).toBeTruthy();
  expect(conserve(view(), cow(1, "young"), wild)).toBeTruthy();
  expect(conserve(view(), cow(1), { ...wild, managed: true })).toBeTruthy();
  expect(conserve(view(), { ...cow(1), name: "mooshroom" }, wild)).toBeTruthy();
  expect(conserve(view(), cow(1), wild)).toBeUndefined();
  expect(
    conserve(
      view(),
      {
        ...cow(1),
        name: "zombie",
        animal: undefined,
      } as unknown as BodyVisibleEntity,
      wild,
    ),
  ).toBeUndefined();
});
it("uses the protocol registry for youth and keeps identifying text out of the decision", () => {
  const bot = {
    registry: {
      entitiesByName: { cow: { metadataKeys: ["custom_name", "baby"] } },
    },
  } as unknown as Bot;
  const entity = (metadata: unknown[]) =>
    ({ name: "cow", metadata }) as unknown as Entity;
  const info = animalInfo(bot, entity(["sample", true]));
  expect(info).toMatchObject({ age: "young", kept: true });
  expect(JSON.stringify(info)).not.toContain("sample");
  expect(animalInfo(bot, entity([]))).toMatchObject({
    age: "adult",
    kept: false,
  });
  expect(animalInfo(bot, entity([null, {}]))?.age).toBe("unknown");
});
it("rejects routine hunting, accessible food, unchecked storage and insufficient evidence", () => {
  expect(conserve(view(undefined, 7), cow(1), wild)).toContain("優先");
  expect(conserve(view(), cow(1))).toBeTruthy();
  for (const stores of ["food", "unchecked"] as const)
    expect(conserve(view(), cow(1), { managed: false, stores })).toContain(
      "保管庫",
    );
  expect(
    conserve(view(undefined, 4, [{ name: "bread", count: 1 }]), cow(1), wild),
  ).toContain("手持ち");
  expect(
    conserve(
      view(
        undefined,
        4,
        [],
        [{ distance: 2, droppedItem: { name: "beef", count: 1 } }],
      ),
      cow(1),
      wild,
    ),
  ).toContain("落とし物");
  expect(hasMeal({ wheat: 2 })).toBe(false);
  expect(hasMeal({ wheat: 3 })).toBe(true);
});

it("reads fleece and shear flags only from registered wool metadata", () => {
  const bot = {
    registry: { entitiesByName: { sheep: { metadataKeys: ["baby", "wool"] } } },
  } as unknown as Bot;
  const read = (value: unknown) =>
    fleece(bot, {
      name: "sheep",
      metadata: [false, value],
    } as unknown as Entity);
  expect(read(undefined)).toEqual({ item: "white_wool", sheared: false });
  expect(read(14)).toEqual({ item: "red_wool", sheared: false });
  expect(read(30)).toEqual({ item: "red_wool", sheared: true });
  expect(read(33)).toBeUndefined();
  expect(read(null)).toBeUndefined();
});
