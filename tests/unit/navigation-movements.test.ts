import pathfinder from "mineflayer-pathfinder";
import { EventEmitter } from "node:events";
import { IndoorDoors } from "../../src/minecraft/indoor-doors.js";
import { passage, openPassage } from "../../src/minecraft/door-passage.js";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Move } from "mineflayer-pathfinder";
import { describe, expect, it } from "vitest";
import { Vec3 } from "vec3";
import {
  correctOpenDoorPath,
  NavigationMovements,
} from "../../src/minecraft/navigation-movements.js";

const require = createRequire(import.meta.url);
const createRegistry = require("prismarine-registry") as (
  version: string,
) => Record<string, unknown>;
const createBlock = require("prismarine-block") as (
  registry: Record<string, unknown>,
) => {
  fromProperties: (
    type: string,
    properties: Record<string, string | boolean>,
    biomeId: number,
  ) => Block;
};
const registry = createRegistry("1.21.11");
const blockFactory = createBlock(registry);
const woodenDoorNames = [
  "oak_door",
  "spruce_door",
  "birch_door",
  "jungle_door",
  "acacia_door",
  "dark_oak_door",
  "mangrove_door",
  "cherry_door",
  "bamboo_door",
  "crimson_door",
  "warped_door",
  "pale_oak_door",
];

function blockKey(position: Vec3): string {
  return `${Math.floor(position.x)},${Math.floor(position.y)},${Math.floor(position.z)}`;
}

function makeDoorBlock(
  name: string,
  half: "lower" | "upper",
  position: Vec3,
  options: {
    readonly open?: boolean | undefined;
    readonly facing?: string | undefined;
    readonly hinge?: string | undefined;
    readonly powered?: boolean | undefined;
  } = {},
): Block {
  const block = blockFactory.fromProperties(
    name,
    {
      half,
      open: options.open ?? true,
      facing: options.facing ?? "north",
      hinge: options.hinge ?? "left",
      powered: options.powered ?? false,
    },
    0,
  );
  block.position = position;
  return block;
}

function postprocessedDoorTop(block: Block): Vec3 {
  const point = new Vec3(0.5, 0, 0.5);
  let count = 1;
  for (const shape of block.shapes) {
    const height = shape[4];
    if (height === point.y) {
      point.x += (shape[0] + shape[3]) / 2;
      point.z += (shape[2] + shape[5]) / 2;
      count += 1;
    } else if (height > point.y) {
      count = 2;
      point.x = 0.5 + (shape[0] + shape[3]) / 2;
      point.y = height;
      point.z = 0.5 + (shape[2] + shape[5]) / 2;
    }
  }
  point.x /= count;
  point.z /= count;
  return block.position.plus(point);
}

function makePathNode(point: Vec3): Move {
  return {
    x: point.x,
    y: point.y,
    z: point.z,
    remainingBlocks: 0,
    cost: 0,
    toBreak: [],
    toPlace: [],
    parkour: false,
    hash: "synthetic",
  };
}

function playerFitsDoorShapes(
  point: Vec3,
  lower: Block,
  upper: Block,
  width: number,
  height: number,
): boolean {
  const halfWidth = width / 2;
  for (const block of [lower, upper]) {
    for (const shape of block.shapes) {
      const overlapsX =
        point.x + halfWidth > block.position.x + shape[0] &&
        point.x - halfWidth < block.position.x + shape[3];
      const overlapsY =
        point.y + height > block.position.y + shape[1] &&
        point.y < block.position.y + shape[4];
      const overlapsZ =
        point.z + halfWidth > block.position.z + shape[2] &&
        point.z - halfWidth < block.position.z + shape[5];
      if (overlapsX && overlapsY && overlapsZ) return false;
    }
  }
  return true;
}

function makeDoorFixture(
  name: string,
  options: {
    readonly open?: boolean;
    readonly facing?: string;
    readonly upperFacing?: string;
    readonly hinge?: string;
    readonly upperHinge?: string;
    readonly powered?: boolean;
    readonly upperPowered?: boolean;
    readonly includeUpper?: boolean;
  } = {},
) {
  const origin = new Vec3(4, 64, 7);
  const lower = makeDoorBlock(name, "lower", origin, {
    open: options.open,
    facing: options.facing,
    hinge: options.hinge,
    powered: options.powered,
  });
  const upper =
    options.includeUpper === false
      ? null
      : makeDoorBlock(name, "upper", origin.offset(0, 1, 0), {
          open: options.open,
          facing: options.upperFacing ?? options.facing,
          hinge: options.upperHinge ?? options.hinge,
          powered: options.upperPowered ?? options.powered,
        });
  const blocks = new Map([[blockKey(lower.position), lower]]);
  if (upper !== null) blocks.set(blockKey(upper.position), upper);
  const bot = {
    entity: { width: 0.6, height: 1.8 },
    blockAt: (position: Vec3) => blocks.get(blockKey(position)) ?? null,
  } as unknown as Bot;
  return { bot, lower, upper };
}

describe("companion pathfinder movements", () => {
  it("walks through hand-operable doors without digging or risky traversal", () => {
    const bot = { registry } as unknown as Bot;
    const movements = new NavigationMovements(bot);
    const blocksArray = registry.blocksArray as {
      readonly id: number;
      readonly name: string;
    }[];
    const handOperableDoors = blocksArray.filter(
      (block) => block.name.endsWith("_door") && block.name !== "iron_door",
    );

    expect(movements).toMatchObject({
      canDig: false,
      canOpenDoors: true,
      allow1by1towers: false,
      allowParkour: false,
      allowSprinting: false,
      maxDropDown: 2,
    });
    expect(movements.openable).toEqual(
      new Set(handOperableDoors.map((block) => block.id)),
    );
  });

  it("counts a two-block dry descent to the feet, without jumping or editing the floor", () => {
    const blocks = new Map<number, string>();
    const bot = {
      registry,
      game: { minY: -64 },
      blockAt: (p: Vec3) => {
        const name =
          p.x === 1 && p.z === 0
            ? (blocks.get(p.y) ?? (p.y <= 60 ? "stone" : "air"))
            : p.y <= 63
              ? "oak_planks"
              : "air";
        const b = blockFactory.fromProperties(name, {}, 0);
        b.position = p;
        return b;
      },
    } as unknown as Bot;
    const from = new Vec3(0, 64, 0);
    const moves = new NavigationMovements(bot);
    const descent = () =>
      moves
        .getNeighbors(Object.assign(from, makePathNode(from)))
        .find((p) => p.x === 1 && p.z === 0);
    expect(descent()).toBeUndefined();
    for (const hazard of [
      "magma_block",
      "cactus",
      "campfire",
      "oak_slab",
      "lava",
    ]) {
      blocks.set(61, hazard);
      expect(descent(), hazard).toBeUndefined();
    }
    blocks.set(61, "oak_planks");
    blocks.set(62, "fire");
    expect(descent()).toBeUndefined();
    blocks.delete(62);
    expect(descent()).toMatchObject({
      y: 62,
      toBreak: [],
      toPlace: [],
      parkour: false,
    });
    moves.exclusionAreasStep.push((b) => (b.position.y === 62 ? 100 : 0));
    expect(descent()).toBeUndefined();
    blocks.set(63, "stone");
    expect(descent()).toMatchObject({ y: 64, toBreak: [], toPlace: [] });
  });
  it("allows only open water as a deep landing", () => {
    const bot = {
      registry,
      game: { minY: -64 },
      blockAt: (p: Vec3) => {
        const b = blockFactory.fromProperties(
          p.y === 50 && p.x === 1
            ? "water"
            : p.y === 50 && p.x === -1
              ? "lava"
              : p.y <= 49
                ? "stone"
                : "air",
          {},
          0,
        );
        b.position = p;
        return b;
      },
    } as unknown as Bot;
    const p = new Vec3(0, 64, 0);
    const deep = new NavigationMovements(bot)
      .getNeighbors(Object.assign(p, makePathNode(p)))
      .filter((n) => n.y < 62);
    expect(deep.map((n) => n.x)).toEqual([1]);
  });
  it("penalizes a closer approach on every replan until the protected move ends", () => {
    const bot = {
      registry,
      game: { minY: -64 },
      blockAt: (p: Vec3) => {
        const b = blockFactory.fromProperties(
          p.y === 63 ? "stone" : "air",
          {},
          0,
        );
        b.position = p;
        return b;
      },
    } as unknown as Bot;
    const moves = new NavigationMovements(bot);
    const step = (x: number, z: number) => {
      const v = new Vec3(x, 64, z);
      return moves.getNeighbors(Object.assign(v, makePathNode(v)));
    };
    const direct = () => step(0, 0).find((m) => m.x === 1 && m.z === 0)?.cost;
    const normal = direct();
    expect(normal).toBeDefined();
    const release = moves.maintainGap({
      hazards: [{ x: 6.5, z: 0.5 }],
      minimum: 5.75,
    });
    expect(direct()).toBeGreaterThan(normal ?? Infinity);
    expect(step(0, 0).find((m) => m.x === 0 && m.z === 1)?.cost).toEqual(
      normal,
    );
    expect(
      step(0, 1).find((m) => m.x === 1 && m.z === 1)?.cost,
    ).toBeGreaterThan(normal ?? Infinity);
    expect(step(0, 4).find((m) => m.x === 1 && m.z === 4)?.cost).toEqual(
      normal,
    );
    release();
    expect(direct()).toEqual(normal);
    // A closer melee contact must not lower the cost of a shortcut
    // that cuts inside a more distant explosive threat's clearance.
    const clear = moves.maintainGap({
      hazards: [
        { x: 0.5, z: -2.5 },
        { x: 6.5, z: 0.5, minimum: 5.75 },
      ],
      minimum: 2.75,
    });
    expect(direct()).toBeGreaterThan(normal ?? Infinity);
    expect(step(0, 0).find((m) => m.x === 0 && m.z === 1)?.cost).toEqual(
      normal,
    );
    clear();
    expect(direct()).toEqual(normal);
    expect(moves.exclusionAreasStep).toHaveLength(0);
  });

  it.each([
    "magma_block",
    "cactus",
    "powder_snow",
    "sweet_berry_bush",
    "pointed_dripstone",
    "campfire",
    "soul_campfire",
    "wither_rose",
    "fire",
    "soul_fire",
    "lava",
  ])("charges for %s where passable without fabricating a floor", (name) => {
    const bot = {
      registry,
      game: { minY: -64 },
      blockAt: (pos: Vec3) => {
        const floor = [
          "magma_block",
          "cactus",
          "pointed_dripstone",
          "campfire",
          "soul_campfire",
        ].includes(name);
        const type =
          pos.x === 1 && pos.y === (floor ? 63 : 64)
            ? name
            : pos.y === 63
              ? "stone"
              : "air";
        const b = blockFactory.fromProperties(
          type,
          type.endsWith("campfire") ? { lit: true } : {},
          0,
        );
        b.position = pos;
        return b;
      },
    } as unknown as Bot;
    const moves = new NavigationMovements(bot);
    const p = new Vec3(0, 64, 0);
    const options = moves.getNeighbors(Object.assign(p, makePathNode(p)));
    const risky = options.find((m) => m.x === 1 && m.z === 0);
    const clean = options.find((m) => m.x === -1 && m.z === 0);
    expect(clean).toBeDefined();
    const support = moves.getBlock(p, 1, -1, 0);
    if (!support.physical) {
      expect(risky).toBeUndefined();
      return;
    }
    expect(risky?.cost).toBeGreaterThan(clean?.cost ?? Infinity);
    expect(Number.isFinite(risky?.cost)).toBe(true);
  });
  it.each([
    [1, 0],
    [0, 1],
  ])(
    "prices a diagonal brushing a bush at %i,%i without blocking it",
    (x, z) => {
      const bot = {
        registry,
        game: { minY: -64 },
        blockAt: (p: Vec3) => {
          const b = blockFactory.fromProperties(
            p.y === 63
              ? "stone"
              : p.x === x && p.y === 64 && p.z === z
                ? "sweet_berry_bush"
                : "air",
            {},
            0,
          );
          b.position = p;
          return b;
        },
      } as unknown as Bot;
      const moves = new NavigationMovements(bot);
      const origin = new Vec3(0, 64, 0);
      const options = moves.getNeighbors(
        Object.assign(origin, makePathNode(origin)),
      );
      const corner = options.find((m) => m.x === 1 && m.z === 1)?.cost;
      const clear = options.find((m) => m.x === -1 && m.z === -1)?.cost;
      expect(Number.isFinite(corner)).toBe(true);
      expect(corner).toBeGreaterThan(clear ?? Infinity);
    },
  );
  it.each([new Vec3(1, 66, 0), new Vec3(0, 66, 1)])(
    "prefers the straight step when a diagonal rise clips the side ceiling at %j",
    (ceiling) => {
      let low = false;
      const bot = {
        registry,
        game: { minY: -64 },
        blockAt: (p: Vec3) => {
          const solid =
            p.y === 63 ||
            (p.y === 64 && p.x + p.z >= 1) ||
            (low && p.equals(ceiling));
          const b = blockFactory.fromProperties(solid ? "stone" : "air", {}, 0);
          b.position = p;
          return b;
        },
      } as unknown as Bot;
      const m = new NavigationMovements(bot);
      const p = new Vec3(0, 64, 0);
      const node = Object.assign(p, makePathNode(p));
      const cost = (x: number, z: number) =>
        m.getNeighbors(node).find((v) => v.x === x && v.z === z && v.y === 65)
          ?.cost;
      const straight = cost(ceiling.z, ceiling.x);
      const diagonal = cost(1, 1);
      expect(straight).toBeDefined();
      expect(diagonal).toBeLessThan((straight ?? 0) + 1);
      low = true;
      expect(cost(ceiling.z, ceiling.x)).toBe(straight);
      expect(cost(1, 1)).toBeGreaterThan((straight ?? 0) + 1);
      expect(Number.isFinite(cost(1, 1))).toBe(true);
    },
  );
  it.each(["magma_block", "powder_snow", "campfire"])(
    "charges for a diagonal passing beside %s even with a safe destination",
    (hazard) => {
      for (const side of [new Vec3(1, 63, 0), new Vec3(0, 63, 1)]) {
        const bot = {
          registry,
          game: { minY: -64 },
          blockAt: (p: Vec3) => {
            const name = p.equals(side) ? hazard : p.y === 63 ? "stone" : "air";
            const b = blockFactory.fromProperties(
              name,
              name === "campfire" ? { lit: true } : {},
              0,
            );
            b.position = p;
            return b;
          },
        } as unknown as Bot;
        const m = new NavigationMovements(bot);
        const node = Object.assign(
          new Vec3(0, 64, 0),
          makePathNode(new Vec3(0, 64, 0)),
        );
        const options = m.getNeighbors(node);
        expect(
          options.find((v) => v.x === 1 && v.z === 1)?.cost,
        ).toBeGreaterThan(
          options.find((v) => v.x === -1 && v.z === -1)?.cost ?? Infinity,
        );
        expect(options.some((v) => v.x === -1 && v.z === -1)).toBe(true);
        expect(options.some((v) => v.x === side.z && v.z === side.x)).toBe(
          true,
        );
      }
    },
  );
  it("turns native open wooden-door top points into clear feet positions", () => {
    const facings = ["north", "east", "south", "west"];
    const hinges = ["left", "right"];
    let corrected = 0;

    for (const name of woodenDoorNames) {
      for (const facing of facings) {
        for (const hinge of hinges) {
          const fixture = makeDoorFixture(name, { facing, hinge });
          if (fixture.upper === null)
            throw new Error("missing upper door half");
          const sourcePoint = postprocessedDoorTop(fixture.lower);
          const node = makePathNode(sourcePoint);
          const result = {
            status: "success" as const,
            cost: 1,
            time: 1,
            visitedNodes: 1,
            generatedNodes: 1,
            path: [node],
          };

          correctOpenDoorPath(fixture.bot, result);

          const halfWidth = fixture.bot.entity.width / 2;
          expect(node.y).toBe(fixture.lower.position.y);
          expect(node.x).toBeGreaterThanOrEqual(
            fixture.lower.position.x + halfWidth,
          );
          expect(node.x).toBeLessThanOrEqual(
            fixture.lower.position.x + 1 - halfWidth,
          );
          expect(node.z).toBeGreaterThanOrEqual(
            fixture.lower.position.z + halfWidth,
          );
          expect(node.z).toBeLessThanOrEqual(
            fixture.lower.position.z + 1 - halfWidth,
          );
          expect(
            Math.abs(node.x - (fixture.lower.position.x + 0.5)) +
              Math.abs(node.z - (fixture.lower.position.z + 0.5)),
          ).toBeGreaterThan(0);
          expect(
            playerFitsDoorShapes(
              new Vec3(node.x, node.y, node.z),
              fixture.lower,
              fixture.upper,
              fixture.bot.entity.width,
              fixture.bot.entity.height,
            ),
          ).toBe(true);
          corrected += 1;
        }
      }
    }

    expect(corrected).toBe(96);
  });

  it("leaves closed, unpowered iron, incomplete, mismatched, and action paths unchanged", () => {
    const closed = makeDoorFixture("oak_door", { open: false });
    const closedNode = makePathNode(postprocessedDoorTop(closed.lower));
    correctOpenDoorPath(closed.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [closedNode],
    });
    expect(closedNode.y).toBe(closed.lower.position.y + 1);

    const iron = makeDoorFixture("iron_door");
    const ironNode = makePathNode(postprocessedDoorTop(iron.lower));
    correctOpenDoorPath(iron.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [ironNode],
    });
    expect(ironNode.y).toBe(iron.lower.position.y + 1);

    const incomplete = makeDoorFixture("oak_door", { includeUpper: false });
    const incompleteNode = makePathNode(postprocessedDoorTop(incomplete.lower));
    correctOpenDoorPath(incomplete.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [incompleteNode],
    });
    expect(incompleteNode.y).toBe(incomplete.lower.position.y + 1);

    const mismatched = makeDoorFixture("oak_door", {
      upperFacing: "south",
    });
    const mismatchedNode = makePathNode(postprocessedDoorTop(mismatched.lower));
    correctOpenDoorPath(mismatched.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [mismatchedNode],
    });
    expect(mismatchedNode.y).toBe(mismatched.lower.position.y + 1);

    const action = makeDoorFixture("oak_door");
    const actionNode = makePathNode(postprocessedDoorTop(action.lower));
    actionNode.toPlace.push(makePathNode(new Vec3(0, 0, 0)));
    correctOpenDoorPath(action.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [actionNode],
    });
    expect(actionNode.y).toBe(action.lower.position.y + 1);
  });

  it("leaves a door waypoint unchanged when its recorded shape cannot fit the Bot", () => {
    const fixture = makeDoorFixture("oak_door");
    if (fixture.upper === null) throw new Error("missing upper door half");
    fixture.lower.shapes = [[0, 0, 0, 0.4, 1, 1]];
    fixture.upper.shapes = [[0, 0, 0, 0.4, 1, 1]];
    const node = makePathNode(postprocessedDoorTop(fixture.lower));

    correctOpenDoorPath(fixture.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [node],
    });

    expect(node.y).toBe(fixture.lower.position.y + 1);
  });
});

describe("powered passage", () => {
  const from = new Vec3(0.5, 64, 0.5);
  const goal = new Vec3(8, 64, 0);
  const door = new Vec3(3, 64, 0);
  function room() {
    const blocks = new Map<string, Block>();
    function put(
      position: Vec3,
      name: string,
      properties: Record<string, string | boolean> = {},
    ) {
      const block = blockFactory.fromProperties(name, properties, 0);
      block.position = position;
      blocks.set(blockKey(position), block);
    }
    const read = (p: Vec3) => blocks.get(blockKey(p)) ?? null;
    for (const y of [0, 1]) {
      put(door.offset(0, y, 0), "iron_door", {
        facing: "east",
        half: y ? "upper" : "lower",
        open: false,
        hinge: "left",
        powered: false,
      });
      put(door.offset(0, y, 1), "stone");
    }
    for (let x = 0; x < 4; x++)
      for (let z = 0; z < 2; z++) put(new Vec3(x, 63, z), "stone");
    const lever = () =>
      put(door.offset(-1, 1, 1), "lever", {
        face: "wall",
        powered: false,
        facing: "west",
      });
    return { read, put, lever };
  }

  it("corrects the waypoint only for a consistent, powered open iron door", () => {
    const fixture = makeDoorFixture("iron_door", { powered: true });
    const node = makePathNode(postprocessedDoorTop(fixture.lower));
    correctOpenDoorPath(fixture.bot, {
      status: "success",
      cost: 1,
      time: 1,
      visitedNodes: 1,
      generatedNodes: 1,
      path: [node],
    });
    expect(node.y).toBe(fixture.lower.position.y);
  });
  it("rejects unrelated, mismatched, missing and ambiguous inputs", () => {
    const { put, read, lever } = room();
    expect(passage(read, from, goal)).toBeUndefined();
    put(door.offset(-1, 1, 1), "lever", {
      face: "wall",
      powered: false,
      facing: "north",
    });
    expect(passage(read, from, goal)).toBeUndefined();
    lever();
    expect(passage(read, from, goal)?.device.name).toBe("lever");
    expect(passage(read, from, new Vec3(1, 64, 0))).toBeUndefined();
    put(door.offset(-1, 0, 0), "stone_pressure_plate", { powered: false });
    expect(passage(read, from, goal)).toBeUndefined();
    put(door.offset(-1, 1, 1), "air");
    expect(passage(read, from, goal)?.device.name).toBe("stone_pressure_plate");
    put(door.offset(0, 1, 0), "air");
    expect(passage(read, from, goal)).toBeUndefined();
  });
  it("requires a short continuous connection without side branches", () => {
    const { put, read } = room();
    const wire = {
      east: "side",
      west: "side",
      north: "none",
      south: "none",
      power: "0",
    };
    put(new Vec3(0, 64, 1), "lever", {
      face: "floor",
      facing: "east",
      powered: false,
    });
    put(new Vec3(2, 64, 1), "redstone_wire", wire);
    expect(passage(read, from, goal)).toBeUndefined();
    put(new Vec3(1, 64, 1), "redstone_wire", wire);
    expect(passage(read, from, goal)?.device.name).toBe("lever");
    put(new Vec3(1, 64, 1), "redstone_wire", { ...wire, north: "side" });
    expect(passage(read, from, goal)).toBeUndefined();
  });
  it("stops before interacting if cancelled on approach or if the input changed", async () => {
    for (const cancel of [true, false]) {
      const { put, read, lever } = room();
      lever();
      const controller = new AbortController();
      const bot = {
        entity: { position: from.clone() },
        blockAt: read,
        pathfinder: {
          goto: () => {
            bot.entity.position = new Vec3(2.5, 64, 0.5);
            if (cancel) controller.abort();
            else put(door.offset(-1, 1, 1), "air");
          },
        },
      };
      let activated = false;
      const attempt = openPassage(
        bot as unknown as Bot,
        goal,
        controller.signal,
        (_block, _face, check) => {
          if (!check()) throw new Error("changed");
          activated = true;
          return Promise.resolve();
        },
      );
      await expect(attempt).rejects.toThrow();
      expect(activated).toBe(false);
    }
  });
});

describe("indoor door upkeep", () => {
  const p = new Vec3(0, 64, -2);
  const allow = () => true;
  function room() {
    const blocks = new Map<string, Block>();
    const put = (
      at: Vec3,
      name: string,
      props: Record<string, string | boolean> = {},
    ) => {
      const b = blockFactory.fromProperties(name, props, 0);
      b.position = at;
      blocks.set(blockKey(at), b);
    };
    const pair = (name = "oak_door", open = true, powered = false) => {
      for (const half of ["upper", "lower"] as const) {
        const at = p.offset(0, half === "lower" ? 0 : 1, 0);
        blocks.set(
          blockKey(at),
          makeDoorBlock(name, half, at, { open, powered }),
        );
      }
    };
    const roof = new Vec3(0, 67, 0);
    for (const at of [
      roof,
      new Vec3(-3, 65, 0),
      new Vec3(3, 65, 0),
      new Vec3(0, 65, 3),
    ])
      put(at, "stone");
    pair();
    const entities: Record<number, unknown> = {};
    const entity = {
      position: new Vec3(0.5, 64, 0.5),
      onGround: true,
      isValid: true,
      height: 1.8,
      width: 0.6,
      type: "player",
    };
    const raw = {
      entity,
      entities,
      health: 20,
      game: { dimension: "overworld" },
      heldItem: null as { name: string } | null,
      blockAt: (pos: Vec3) =>
        blocks.get(blockKey(pos)) ?? blockFactory.fromProperties("air", {}, 0),
      getControlState: () => false,
      pathfinder: { isMoving: () => false },
      canSeeBlock: () => true,
    };
    const bot = raw as unknown as Bot;
    const next = () => new IndoorDoors().next(bot, allow);
    return { bot, raw, entities, pair, put, roof, next };
  }
  it.each(["resume", "abort", "unrelated"])(
    "keeps the original walk after a torch stop (%s)",
    async (scenario) => {
      const { bot, raw } = room();
      const events = new EventEmitter();
      Object.assign(bot, {
        on: events.on.bind(events),
        removeListener: events.removeListener.bind(events),
      });
      const goal = new pathfinder.goals.GoalBlock(8, 64, 0);
      const controller = new AbortController();
      let stops = 0,
        walks = 0,
        placements = 0;
      Object.assign(raw.pathfinder, {
        setGoal: (target: unknown) => {
          expect(target).toBeNull();
          stops++;
        },
        goto: async (target: unknown) => {
          expect(target).toBe(goal);
          if (++walks > 1) return;
          raw.entity.position.x += 1;
          events.emit("move");
          events.emit("move");
          if (scenario === "unrelated") throw Error("no path");
          throw Object.assign(Error("pause"), { name: "GoalChanged" });
        },
      });
      const promise = new IndoorDoors().travel(
        bot,
        goal,
        controller.signal,
        undefined,
        async () => {
          throw Error("unexpected door");
        },
        allow,
        (feet) =>
          feet.x === 1
            ? async () => {
                expect(events.eventNames()).toEqual([]);
                placements++;
                // No confirmed placement. The route still has to resume unless aborted.
                if (scenario === "abort") controller.abort();
              }
            : undefined,
      );
      if (scenario === "resume") await promise;
      else await expect(promise).rejects.toThrow();
      expect(stops).toBe(1);
      expect(placements).toBe(scenario === "unrelated" ? 0 : 1);
      expect(walks).toBe(scenario === "resume" ? 2 : 1);
      expect(events.eventNames()).toEqual([]);
    },
  );

  it.each([
    "feet",
    "head",
    "beside",
    "behind",
    "still-blocked",
    "changed",
    "cancelled",
    "busy",
    "superseded",
  ])(
    "reconsiders an abandoned passage once when it reopens: %s",
    async (scenario) => {
      const { bot, raw } = room();
      const events = new EventEmitter();
      Object.assign(bot, {
        on: events.on.bind(events),
        removeListener: events.removeListener.bind(events),
      });
      const goal = new pathfinder.goals.GoalBlock(0, 64, -8);
      const stop = new AbortController();
      const at = p.offset(
        scenario === "beside" ? 1 : 0,
        scenario === "head" ? 1 : 0,
        0,
      );
      const block = (name: string) => {
        const b = blockFactory.fromProperties(name, {}, 0);
        b.position = at;
        return b;
      };
      const requests: unknown[] = [];
      Object.assign(raw.pathfinder, {
        goal,
        isMining: () => false,
        isBuilding: () => scenario === "busy",
        setGoal: (value: unknown) => requests.push(value),
        goto: async () => {
          const path = [p.offset(0.5, 0, 0.5)];
          events.emit("path_update", { path });
          if (scenario === "behind") path.shift();
          events.emit("blockUpdate", block("air"), block("stone"));
          events.emit("path_update", { path: [p.offset(0, 0, 5)] });
          if (scenario === "cancelled") stop.abort();
          if (scenario === "superseded")
            Object.assign(raw.pathfinder, { goal: null });
          if (scenario === "still-blocked") return;
          events.emit(
            "blockUpdate",
            block("stone"),
            block(scenario === "changed" ? "lava" : "air"),
          );
          if (scenario === "changed") return;
          events.emit("blockUpdate", block("air"), block("stone"));
          events.emit("blockUpdate", block("stone"), block("air"));
        },
      });
      await new IndoorDoors().travel(
        bot,
        goal,
        stop.signal,
        allow,
        async () => {
          throw Error("unexpected use");
        },
      );
      expect(requests).toEqual(
        ["feet", "head"].includes(scenario) ? [goal] : [],
      );
      expect(events.eventNames()).toEqual([]);
    },
  );
  it.each([
    "across",
    "away",
    "protected",
    "abort",
    "manual",
    "upper",
    "open",
    "iron",
    "powered",
    "changed",
    "late",
    "here",
  ])(
    "checks the door in the starting cell before pathfinding: %s",
    async (scenario) => {
      const { bot, raw, pair, put } = room();
      const events = new EventEmitter();
      Object.assign(bot, {
        on: events.on.bind(events),
        removeListener: events.removeListener.bind(events),
      });
      raw.entity.position = p.offset(0.5, 0, 0.51);
      pair(
        scenario === "iron" ? "iron_door" : "oak_door",
        scenario === "open",
        scenario === "powered",
      );
      if (scenario === "upper") put(p.offset(0, 1, 0), "air");
      const stop = new AbortController();
      if (scenario === "abort") stop.abort();
      const record: string[] = [];
      Object.assign(raw.pathfinder, {
        goto: async () => {
          record.push("walk");
        },
      });
      const route = new IndoorDoors().travel(
        bot,
        new pathfinder.goals.GoalNear(
          0,
          64,
          scenario === "away" ? -5 : 1,
          scenario === "here" ? 5 : 0.5,
        ),
        stop.signal,
        scenario === "manual"
          ? undefined
          : (pos) => scenario !== "protected" || pos.y !== 65,
        async (block, valid) => {
          if (scenario === "changed") pair();
          if (!valid()) throw Error("changed");
          expect(block.position).toEqual(p);
          record.push("open");
          if (scenario === "late") setTimeout(() => pair(), 350);
          else pair();
        },
      );
      if (["abort", "changed"].includes(scenario)) {
        await expect(route).rejects.toThrow();
        expect(record).toEqual([]);
      } else {
        await route;
        expect(record).toEqual(
          scenario === "across" || scenario === "late"
            ? ["open", "walk"]
            : ["walk"],
        );
      }
    },
  );
  it.each([
    "clear",
    "occupied",
    "protected",
    "powered",
    "interrupted",
    "arrival",
    "landing",
    "injured",
    "outside",
  ])(
    "secures the actual crossed threshold before resuming the trip: %s",
    async (scenario) => {
      const { bot, raw, entities, pair, put } = room();
      const events = new EventEmitter();
      Object.assign(bot, {
        on: events.on.bind(events),
        removeListener: events.removeListener.bind(events),
        registry: { entitiesByName: {} },
      });
      for (const q of [
        new Vec3(0, 67, -1),
        new Vec3(-3, 65, -1),
        new Vec3(3, 65, -1),
      ])
        put(q, "stone");
      const stop = new AbortController();
      const returning = scenario === "arrival" || scenario === "outside";
      if (returning) raw.entity.position = new Vec3(0.5, 64, -3.5);
      if (scenario === "outside") {
        put(new Vec3(0, 67, -1), "air");
        put(new Vec3(0, 67, 0), "air");
      }
      if (scenario === "injured") bot.health = 3;
      const close = ["clear", "arrival", "landing", "injured"].includes(
        scenario,
      );
      let runs = 0,
        clicks = 0;
      Object.assign(raw.pathfinder, {
        setGoal: () => {
          if (scenario === "interrupted") stop.abort();
        },
        goto: async () => {
          runs++;
          if (runs > 1) return;
          if (scenario === "powered") pair("oak_door", true, true);
          const path = returning
            ? [-2.5, -1.5, -0.5, 0.5]
            : scenario === "landing"
              ? [-0.5, -1.5, -2.5, -3.1, -3.4]
              : [-0.5, -1.5, -2.5, -3.5];
          for (const z of path) {
            raw.entity.position = new Vec3(0.5, 64, z);
            raw.entity.onGround = scenario !== "landing" || z !== -3.1;
            if (scenario === "occupied" && z < -2)
              entities[4] = {
                ...raw.entity,
                position: new Vec3(0.5, 64, -1.5),
              };
            events.emit("move");
          }
          if (close || scenario === "interrupted")
            throw Object.assign(Error(), { name: "GoalChanged" });
        },
      });
      const route = new IndoorDoors().travel(
        bot,
        new pathfinder.goals.GoalNear(0, 64, returning ? 2 : -6, 1),
        stop.signal,
        () => scenario !== "protected",
        async (_, valid) => {
          expect(valid()).toBe(true);
          clicks++;
          pair("oak_door", false);
        },
      );
      if (scenario === "interrupted") await expect(route).rejects.toThrow();
      else await route;
      expect(clicks).toBe(close ? 1 : 0);
      expect(runs).toBe(close ? 2 : 1);
      expect(events.listenerCount("move")).toBe(0);
    },
  );

  it("requires both halves closed and consistent, throttles a reopening and permits another door", () => {
    const { bot, pair, put, raw, next } = room();
    const doors = new IndoorDoors();
    pair("waxed_copper_door");
    const door = doors.next(bot, allow, 100);
    expect(door?.canClose(bot)).toBe(true);
    expect(door?.closed(bot)).toBe(false);
    raw.heldItem = { name: "iron_axe" };
    expect(door?.canClose(bot)).toBe(false);
    raw.heldItem = { name: "honeycomb" };
    expect(next()).toBeUndefined();
    raw.heldItem = null;
    put(p, "waxed_copper_door", {
      half: "lower",
      open: false,
      powered: false,
      hinge: "left",
      facing: "north",
    });
    expect(door?.canClose(bot)).toBe(false);
    expect(door?.closed(bot)).toBe(false);
    pair("waxed_copper_door", false);
    expect(door?.closed(bot)).toBe(true);
    pair("waxed_copper_door");
    expect(doors.next(bot, allow, 2000)).toBeUndefined();
    const other = new Vec3(2, 64, 0);
    put(other, "oak_fence_gate", {
      open: true,
      powered: false,
      facing: "east",
      in_wall: false,
    });
    expect(doors.next(bot, allow, 3000)?.position).toEqual({
      x: 2,
      y: 64,
      z: 0,
    });
    expect(doors.next(bot, allow, 31000)?.position).toEqual({
      x: 0,
      y: 64,
      z: -2,
    });
  });
  it("only approaches along a covered, permitted floor while idle", () => {
    const { bot, put, pair } = room();
    pair("oak_door", false);
    for (let z = 0; z < 11; z++) {
      put(new Vec3(0, 63, z), "stone");
      put(new Vec3(0, 67, z), "stone");
      if (z > 0) put(new Vec3(0, 65, z), "air");
    }
    for (const half of ["lower", "upper"] as const)
      put(new Vec3(0, half === "lower" ? 64 : 65, 11), "oak_door", {
        open: true,
        hinge: "left",
        half,
        powered: false,
        facing: "south",
      });
    const attempt = () => new IndoorDoors().next(bot, allow, 1000, true);
    expect(new IndoorDoors().next(bot, allow)).toBeUndefined();
    expect(attempt()?.approach?.z).toBe(9.5);
    expect(
      new IndoorDoors().next(bot, (t) => t.z !== 5, 1000, true),
    ).toBeUndefined();
    put(new Vec3(0, 67, 6), "air");
    expect(attempt()).toBeUndefined();
    put(new Vec3(0, 67, 6), "stone");
    put(new Vec3(0, 63, 5), "magma_block");
    expect(attempt()?.approach?.z).toBe(9.5);
    for (let z = 5; z <= 20; z++) {
      put(new Vec3(0, 63, z), "stone");
      put(new Vec3(0, 64, z), "air");
      put(new Vec3(0, 65, z), "air");
      put(new Vec3(0, 67, z), "stone");
    }
    put(new Vec3(0, 64, 21), "oak_fence_gate", {
      open: true,
      powered: false,
      facing: "east",
      in_wall: false,
    });
    expect(attempt()?.approach?.z).toBe(10.5);
    const route = new IndoorDoors();
    expect(route.next(bot, allow, 1000, true)?.approach?.z).toBe(10.5);
    expect(route.next(bot, allow, 2100, true)).toBeUndefined();
    for (const wall of [
      new Vec3(3, 65, 10),
      new Vec3(-3, 65, 10),
      new Vec3(0, 65, -1),
    ])
      put(wall, "stone");
    bot.entity.position = new Vec3(0.5, 64, 10.5);
    expect(route.next(bot, allow, 3300, true)?.approach?.z).toBe(19.5);
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    const bed = (z: number, occupied = false) =>
      put(new Vec3(0, 64, z), "white_bed", {
        part: z === 0 ? "head" : "foot",
        facing: "north",
        occupied,
      });
    bed(1);
    expect(attempt()).toBeUndefined();
    bed(0);
    expect(attempt()?.approach?.z).toBe(2.5);
    bed(1, true);
    expect(attempt()).toBeUndefined();
  });
  it("checks protection, occupants, movement and line of sight again just before use", () => {
    const { raw, entities, bot, next } = room();
    let permitted = true;
    const permit = (at: { y: number }) => permitted || at.y === 64;
    const door = new IndoorDoors().next(bot, permit);
    expect(door?.canClose(bot)).toBe(true);
    permitted = false;
    const skipped: string[] = [];
    const check = () =>
      new IndoorDoors().next(bot, permit, 1000, false, (reason) =>
        skipped.push(reason),
      );
    expect(check()).toBeUndefined();
    expect(skipped).toEqual(["権限外"]);
    expect(door?.canClose(bot)).toBe(false);
    permitted = true;
    entities[1] = { ...raw.entity, position: p.offset(0.5, 0, -0.5) };
    expect(check()).toBeUndefined();
    expect(skipped.at(-1)).toBe("通行中");
    expect(door?.canClose(bot)).toBe(false);
    delete entities[1];
    raw.entity.position = p.offset(0.5, 0, 0.5);
    expect(next()).toBeUndefined();
    raw.entity.position = new Vec3(0.5, 64, 0.5);
    raw.pathfinder.isMoving = () => true;
    expect(door?.canClose(bot)).toBe(false);
    raw.pathfinder.isMoving = () => false;
    raw.canSeeBlock = () => false;
    expect(door?.canClose(bot)).toBe(false);
    expect(next()).toBeUndefined();
  });
  it("ignores outdoors, leaf cover, partial doors, mismatches, closed and redstone doors", () => {
    const { pair, put, next, roof } = room();
    pair("iron_door");
    expect(next()).toBeUndefined();
    pair("oak_door", true, true);
    expect(next()).toBeUndefined();
    pair("oak_door", false);
    expect(next()).toBeUndefined();
    pair();
    put(p.offset(0, 1, 0), "oak_door", {
      half: "upper",
      open: true,
      powered: false,
      hinge: "right",
      facing: "north",
    });
    expect(next()).toBeUndefined();
    put(p.offset(0, 1, 0), "air");
    expect(next()).toBeUndefined();
    pair();
    put(roof, "oak_leaves", {
      persistent: true,
      distance: "1",
      waterlogged: false,
    });
    expect(next()).toBeUndefined();
    put(roof, "air");
    expect(next()).toBeUndefined();
  });
  it("distinguishes ladder hatches from trim, iron and waterlogged trapdoors", () => {
    const { put, pair, next, bot } = room();
    pair("oak_door", false);
    const hatch = p.offset(0, -1, 0);
    const props = {
      open: true,
      powered: false,
      waterlogged: false,
      half: "top",
      facing: "north",
    };
    put(hatch, "oak_trapdoor", props);
    expect(next()).toBeUndefined();
    put(hatch.offset(0, -1, 0), "ladder", {
      facing: "east",
      waterlogged: false,
    });
    expect(next()?.position).toEqual({ x: 0, y: 63, z: -2 });
    const candidate = next();
    put(hatch.offset(0, -1, 0), "air");
    expect(candidate?.canClose(bot)).toBe(false);
    put(hatch.offset(0, -1, 0), "ladder", {
      facing: "east",
      waterlogged: false,
    });
    put(hatch, "iron_trapdoor", props);
    expect(next()).toBeUndefined();
    put(hatch, "oak_trapdoor", { ...props, waterlogged: true });
    expect(next()).toBeUndefined();
  });
});
