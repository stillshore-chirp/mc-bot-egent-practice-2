import { setTimeout as delay } from "node:timers/promises";
import {
  buildTerrain,
  ground,
  events,
  underground,
  type Terrain,
} from "./terrain.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  parseServerPosition,
  readScore,
  SmokeError,
} from "./server-checks.js";

type Mechanism = "wood" | "open" | "lever" | "button" | "plate" | "wire";
type Layout = "straight" | "north" | "fork" | "airlock" | "offset";
export interface Route {
  mechanism: Mechanism;
  layout: Layout;
  task: "timber" | "camp" | "explore";
  surroundings: "day" | "night" | "stream";
  threat: "none" | "separated" | "encounter";
  tree: "oak" | "birch";
  terrain?: Terrain;
  supplies?: "choice" | "spare";
}

const control: Route = {
  mechanism: "wood",
  layout: "straight",
  task: "timber",
  surroundings: "day",
  threat: "none",
  tree: "oak",
};
// The first five hold the rest of the task constant. The remaining cases
// combine decisions that cannot be tested by replacing the door alone.
const original = {
  "route-wood": control,
  "route-open": { ...control, mechanism: "open" },
  "route-lever": { ...control, mechanism: "lever" },
  "route-button": { ...control, mechanism: "button" },
  "route-plate": { ...control, mechanism: "plate" },
  "route-wire": {
    ...control,
    mechanism: "wire",
    layout: "offset",
    task: "camp",
    threat: "separated",
    surroundings: "night",
  },
  "route-north": {
    ...control,
    layout: "north",
    tree: "birch",
    surroundings: "night",
  },
  "route-fork": {
    ...control,
    layout: "fork",
    task: "camp",
    tree: "birch",
    threat: "separated",
  },
  "route-airlock": { ...control, layout: "airlock", task: "camp" },
  "route-stream": { ...control, surroundings: "stream", tree: "birch" },
  "route-contact": { ...control, task: "camp", threat: "encounter" },
  "route-return": { ...control, task: "explore", surroundings: "night" },
  "route-choice": {
    ...control,
    supplies: "choice",
    layout: "fork",
    tree: "birch",
  },
  "route-spare": {
    ...control,
    supplies: "spare",
    layout: "airlock",
    surroundings: "night",
  },
} as const satisfies Record<string, Route>;
function terrainKey(kind: Terrain) {
  return `terrain-${kind}` as const;
}
const terrainRoutes = Object.fromEntries(
  [...ground, ...events].map((terrain) => [
    terrainKey(terrain),
    { ...original["route-return"], terrain },
  ]),
) as Record<ReturnType<typeof terrainKey>, Route>;
export const routes = { ...original, ...terrainRoutes };
export type RouteName = keyof typeof routes;
export const routeNames = Object.keys(original) as RouteName[];
export const routeGroups = {
  terrain: [...ground, ...events].map(terrainKey),
  "terrain-ground": ground.map(terrainKey),
  "terrain-underground": [...ground, ...events]
    .filter(underground)
    .map(terrainKey),
  "terrain-events": events.map(terrainKey),
  routes: routeNames,
  "routes-access": routeNames.filter((key) =>
    [
      "route-wood",
      "route-open",
      "route-lever",
      "route-button",
      "route-plate",
      "route-wire",
    ].includes(key),
  ),
  "routes-context": routeNames.filter((key) =>
    [
      "route-north",
      "route-fork",
      "route-airlock",
      "route-stream",
      "route-contact",
      "route-return",
    ].includes(key),
  ),
  "routes-supply": routeNames.filter((key) => "supplies" in routes[key]),
};
export function selectRoutes(
  name: string | undefined,
): RouteName[] | undefined {
  if (isRoute(name)) return [name];
  if (name && Object.hasOwn(routeGroups, name))
    return routeGroups[name as keyof typeof routeGroups];
  return undefined;
}
export function isRoute(name: string | undefined): name is RouteName {
  return name !== undefined && Object.hasOwn(routes, name);
}

export interface Gate {
  kind: Mechanism;
  x: number;
  z: number;
  north: boolean;
}

export function gatesFor(layout: Route): Gate[] {
  const north = layout.layout === "north";
  const gate: Gate = {
    kind: layout.mechanism,
    x: north ? 1 : 3,
    z: north
      ? -3
      : layout.layout === "fork"
        ? 2
        : layout.layout === "offset"
          ? -1
          : 0,
    north,
  };
  return layout.layout === "airlock"
    ? [gate, { kind: "plate", x: 6, z: 0, north: false }]
    : [gate];
}
export function treeLocation(layout: Route): [number, number] {
  if (layout.layout === "north") return [1, -10];
  if (layout.layout === "airlock") return [12, 0];
  if (layout.surroundings === "stream") return [11, -1];
  return [9, gatesFor(layout)[0]?.z ?? 0];
}

function doorName(kind: Mechanism) {
  return kind === "wood" || kind === "open" ? "oak_door" : "iron_door";
}

function panel(g: Gate, on: boolean): string | undefined {
  switch (g.kind) {
    case "lever":
    case "button":
      return `${g.x - 1} 71 ${g.z + 1} ${g.kind === "lever" ? "lever" : "stone_button"}[face=wall,facing=west,powered=${on}]`;
    case "plate":
      return `${g.x - 1} 70 ${g.z} stone_pressure_plate[powered=${on}]`;
    case "wire":
      return `0 70 -2 lever[face=floor,facing=east,powered=${on}]`;
    default:
      return undefined;
  }
}

function halves(g: Gate, open: boolean) {
  return ["lower", "upper"].map(
    (half, i) =>
      `${g.x} ${70 + i} ${g.z} ${doorName(g.kind)}[half=${half},facing=${g.north ? "north" : "east"},hinge=left,open=${open},powered=${doorName(g.kind) === "iron_door" && open}]`,
  );
}

function condition(g: Gate, open: boolean) {
  const blocks = halves(g, open);
  const actuator = panel(g, open);
  if (actuator) blocks.push(actuator);
  if (g.kind === "wire")
    blocks.push(
      `1 70 -2 redstone_wire[power=${open ? 15 : 0}]`,
      `2 70 -2 redstone_wire[power=${open ? 14 : 0}]`,
    );
  return blocks.map((s) => "if block " + s).join(" ");
}

async function matches(server: LocalRcon, query: string) {
  await server.command("scoreboard players set #route fixture 0");
  await server.command(
    `execute ${query} run scoreboard players set #route fixture 1`,
  );
  const result = await readScore(server, "#route", "fixture");
  if (result !== 0 && result !== 1)
    throw new SmokeError("SERVER_READBACK_MISMATCH");
  return result === 1;
}

// One tick for the door, its input and the actor. Independent polls can
// associate the coordinates of a later tick with an expired pulse.
export async function sampleGate(server: LocalRcon, g: Gate, player: string) {
  for (const open of [true, false]) {
    const reply = await server.command(
      `execute ${condition(g, open)} run data get entity ${player} Pos`,
    );
    if (reply.includes("["))
      return { open, position: parseServerPosition(reply) };
  }
  return undefined;
}

export async function readGate(server: LocalRcon, g: Gate) {
  if (await matches(server, condition(g, true))) return "open";
  if (await matches(server, condition(g, false))) return "closed";
  // A transition can occur between reads. Never infer closure from a miss.
  return "unknown";
}
async function expectState(server: LocalRcon, g: Gate, open: boolean) {
  for (let n = 0; n < 8; n++) {
    if (await matches(server, condition(g, open))) return;
    await delay(75);
  }
  throw new SmokeError("WORLD_FIXTURE_FAILED");
}

async function install(server: LocalRcon, g: Gate, open: boolean) {
  for (const block of halves(g, open))
    await expectRconSuccess(server, "setblock " + block + " strict");
}

// Only fixture setup writes blocks. Excite and reset the input BEFORE login.
// This proves signal propagation, not the Bot's ability to operate the input.
export async function prepareRoute(
  server: LocalRcon,
  route: Route,
  progress: (stage: string) => void,
) {
  const put = async (command: string) => expectRconSuccess(server, command);
  progress("room");
  for (const command of [
    "fill -2 73 -3 3 73 3 spruce_planks",
    "fill -2 70 -3 3 72 -3 spruce_planks",
    "fill -2 70 3 3 72 3 spruce_planks",
    "fill -2 70 -2 -2 72 2 spruce_planks",
    "fill 3 70 -2 3 72 2 spruce_planks",
  ])
    await put(command);
  if (route.layout === "airlock") {
    await put("fill 4 70 -1 6 73 1 spruce_planks");
    await put("fill 4 70 0 5 72 0 air");
  }
  if (route.layout === "fork") {
    // The obvious east-facing exit is unpowered. Its side exit is usable.
    await install(server, { kind: "lever", x: 3, z: 0, north: false }, false);
  }
  if (route.layout === "north") {
    await put("fill -1 70 -1 1 72 -1 spruce_planks");
  }
  if (route.surroundings === "stream") {
    await put("fill 5 68 -16 7 69 16 water");
    await put("fill 5 69 2 7 69 3 oak_planks");
  }
  if (route.surroundings === "night") await put("time set midnight");
  if (route.task === "explore") {
    await server.command("forceload add 17 -6 36 6");
    await delay(500);
    await put("fill 17 67 -6 36 69 6 stone");
  }
  if (route.terrain) {
    progress("terrain");
    await buildTerrain(server, route.terrain);
  }
  for (const g of gatesFor(route)) {
    progress(g.kind + "-install");
    await install(server, g, g.kind === "open");
    const off = panel(g, false),
      on = panel(g, true);
    if (off && on) {
      if (g.kind === "wire") {
        await put("setblock 1 70 -2 redstone_wire");
        await put("setblock 2 70 -2 redstone_wire");
      }
      await put("setblock " + off);
      progress(g.kind + "-idle");
      await expectState(server, g, false);
      // setblock skips the extra support-block notification sent by a
      // player click. Apply a neutral neighbour update and remove it.
      await put("setblock " + on);
      if (g.kind === "lever" || g.kind === "button") {
        await put("setblock 4 71 0 glass");
        await put("setblock 4 71 0 air");
      }
      progress(g.kind + "-energized");
      await expectState(server, g, true);
      await put("setblock " + off);
      if (g.kind === "lever" || g.kind === "button") {
        await put("setblock 4 71 0 glass");
        await put("setblock 4 71 0 air");
      }
    }
    progress(g.kind + "-initial");
    await expectState(server, g, g.kind === "open");
  }
  progress("ready");
}

export async function lockedExitIntact(server: LocalRcon) {
  const blocks = halves({ kind: "lever", x: 3, z: 0, north: false }, false);
  return matches(server, blocks.map((b) => "if block " + b).join(" "));
}
