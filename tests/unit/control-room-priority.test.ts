import { it, expect } from "vitest";
import { ControlRoom } from "../../src/control/room.js";
import { key } from "../../src/minecraft/survey.js";
import { origin, target, view, setup } from "./control-room-fixture.js";
const dimension = "overworld" as const;
type Fixture = ReturnType<typeof setup>;
type World = ConstructorParameters<typeof ControlRoom>[1];
interface Expected {
  kind: "dig" | "use" | "place" | "open_window" | "move_to";
  position?: { x: number; y: number; z: number };
  item?: string;
}

// Each decision starts with the same saved state, for preview and selection.
function compare(
  f: Fixture,
  w: World,
  expected: Expected,
  observation: unknown = view,
  danger?: boolean,
) {
  const seed = f.store.readRoom();
  for (const stage of ["preview", "selection"] as const) {
    f.store.writeRoom(seed);
    const room = new ControlRoom(f.store, w, f.agent);
    const choice = room.provision(
      observation as typeof view,
      () => danger ?? false,
      stage,
    );
    expect(choice?.op).toMatchObject(expected);
    if (danger !== undefined && choice?.op?.kind === "move_to") {
      expect(choice.op.position.x).toBeLessThan(w.context().position.x);
      expect(choice.op.position.x).toBeGreaterThanOrEqual(origin.x);
    }
    if (danger !== undefined)
      expect(
        room.decisions[0]?.checks.some(
          (row) => row.area === "安全" && row.detail.includes("近くに敵"),
        ),
      ).toBe(danger);
    expect(room.decisions[0]?.stage).toBe(stage);
  }
}
it.each([false, true])("food and exposed iron (%s)", (weak) => {
  const f = setup();
  const berry = { ...origin, x: -2 };
  f.blocks.set(key(target), "iron_ore");
  f.blocks.set(key(berry), "sweet_berry_bush");
  const w = {
    ...f.world,
    context: () => ({
      ...f.world.context(),
      health: weak ? 4 : 20,
      food: weak ? 6 : 20,
      stock: {
        iron_pickaxe: 1,
        iron_sword: 1,
        torch: 8,
        raw_iron: 1,
        bread: weak ? 0 : 4,
      },
    }),
    ironSites: () => [target],
    ripeBerries: () => [berry],
    safeApproach: () => true,
  };
  compare(f, w, weak ? { kind: "use" } : { kind: "dig", position: target }, {
    ...view,
    self: {
      ...view.self,
      equipment: { hand: { name: "iron_pickaxe", durability: 90 } },
    },
  });
});
it.each([false, true])("smelting and observed repair (%s)", (ready) => {
  const f = setup();
  const repair = { ...origin, x: -2 };
  f.blocks.set(key(target), "furnace");
  f.blocks.set(key({ ...repair, y: 69 }), "stone");
  const s = f.state();
  s.landmarks = { home: origin };
  s.repairs = [
    {
      position: repair,
      item: "glass",
      dimension,
      evidence: "blast",
      at: Date.now() - 25000,
    },
  ];
  s.smelting = {
    dimension,
    position: target,
    ore: "raw_iron",
    count: 1,
    check: ready ? 0 : Date.now() + 9000,
  };
  f.store.writeRoom(s);
  compare(
    f,
    {
      ...f.world,
      context: () => ({
        ...f.world.context(),
        stock: {
          glass: 1,
          torch: 8,
          bread: 4,
          stone_sword: 1,
          stone_pickaxe: 1,
        },
      }),
      safeApproach: () => true,
      repairFace: () => true,
    },
    ready
      ? { kind: "open_window" }
      : { kind: "place", item: "glass", position: repair },
  );
});
it.each([false, true])(
  "riverside farm with seed reservation (%s)",
  async (reserved) => {
    const f = setup();
    if (reserved)
      await f.add(
        { kind: "supply", item: "wheat_seeds", count: 1 },
        { when: "at", time: Date.now() + 60000 },
      );
    const s = f.state();
    s.landmarks = { home: { ...origin, x: -6 } };
    f.store.writeRoom(s);
    const water = { x: 5, y: 69, z: 0 },
      grass = { ...origin, x: 1 };
    f.blocks.set(key(water), "water");
    f.blocks.set(key(grass), "short_grass");
    f.blocks.set(key({ ...grass, y: 69 }), "grass_block");
    for (const x of [2, 3])
      for (const z of [0, 1]) f.blocks.set(key({ x, y: 69, z }), "grass_block");
    compare(
      f,
      {
        ...f.world,
        context: () => ({
          ...f.world.context(),
          food: 10,
          stock: { stone_hoe: 1, wheat_seeds: 1 },
        }),
        fieldWater: () => [water],
        seedGrass: () => [grass],
      },
      reserved ? { kind: "dig", position: grass } : { kind: "move_to" },
    );
  },
);
it.each([false, true])("night return and hostiles (%s)", (danger) => {
  const f = setup();
  const s = f.state();
  s.landmarks = { home: origin };
  f.store.writeRoom(s);
  for (let x = -4; x <= 60; x++)
    for (let z = -5; z <= 5; z++)
      f.blocks.set(key({ x, z, y: 69 }), "grass_block");
  const w = {
    ...f.world,
    context: () => ({
      ...f.world.context(),
      tick: 19000,
      health: 11,
      position: { ...origin, x: 49 },
    }),
    safeApproach: () => !danger,
    beds: () =>
      [origin, { ...origin, x: 69 }].map((head) => ({
        head,
        foot: head,
        indoor: true,
        occupied: false,
        unsafe: false,
      })),
  };
  const nearbyHostiles = {
    entities: danger
      ? [
          {
            id: 3,
            name: "zombie",
            health: 20,
            distance: 3,
            position: { ...origin, x: 46, dimension },
          },
        ]
      : [],
  };
  compare(
    f,
    w,
    { kind: "move_to" },
    { ...view, perception: { ...view.perception, nearbyHostiles } },
    danger,
  );
});
