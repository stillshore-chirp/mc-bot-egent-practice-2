import { buttonPassage } from "./door-passage.js";
import { footingMaterials } from "./footing.js";
import { setImmediate as yieldTurn } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pathfinder, { type Move, type goals } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { NavigationMovements } from "./navigation-movements.js";

export interface TerrainPolicy {
  stock(name: string): number;
  use?(p: Vec3): boolean;
  canLight?(p: Vec3): boolean;
  lit?(p: Vec3, current: () => boolean): Promise<void>;
  dig(p: Vec3): boolean;
  place(p: Vec3, item: string): boolean;
  equip(item: string): boolean;
}
export type Access = () => TerrainPolicy | undefined;
export type Edit = { at: Vec3; state: number; from: Vec3 } & (
  | { kind: "gate" }
  | { kind: "dig" }
  | { kind: "place"; item: string; face: Vec3 }
);
const vector = ({ x, y, z }: Pick<Move, "x" | "y" | "z">) => new Vec3(x, y, z);
// Unloaded cells from the pathfinder have no name.
const isGate = (name: unknown) =>
  typeof name === "string" && name.endsWith("_fence_gate");
const air = (b: string) => b === "air" || b === "cave_air";

// A navigation shortcut is not a request to dismantle a building.
// Keep deliberate mining and repairs on their separate operation paths.
const built =
  /(?:_door|_trapdoor|_button|_fence|_fence_gate|_planks|_stairs|_slab|_wall|_bricks|_concrete|_terracotta|_wool|_bed|_sign|_pane|glass|chest|furnace|_table|_lantern|_pressure_plate)$|^(?:iron_block|gold_block|diamond_block|emerald_block|copper_block|bricks|cobblestone|cobbled_deepslate|barrel|ladder|hopper|lantern|lever|iron_bars|bookshelf|scaffolding)$/u;
function routeMaterial(name: string) {
  return !built.test(name);
}

// Stone and soil can be walls too. Trace only the selected cut, not every
// explored pathfinder neighbor. A gap ends the connection to the doorway.
export function canCutForTravel(bot: Bot, at: Vec3) {
  const b = bot.blockAt(at, false);
  if (!b || !routeMaterial(b.name)) return false;
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    for (let i = 1; i <= 16; i++) {
      const q = bot.blockAt(at.offset(i * dx, 0, i * dz), false);
      if (!q || q.name === "bedrock") break;
      if (q.name.endsWith("_door") || isGate(q.name)) return false;
      if (q.boundingBox !== "block") break;
    }
  }
  return true;
}

// mineflayer-pathfinder types its placement descriptors as Move; the runtime
// gives a reference block, an outward face, or a door interaction.
function placement(entry: Move) {
  const p = entry as Move & {
    useOne?: boolean;
    dx: number;
    dy: number;
    dz: number;
  };
  if (p.useOne) return;
  const face = new Vec3(p.dx, p.dy, p.dz);
  if (face.norm() !== 1) throw Error("Invalid route placement");
  return { at: vector(p).plus(face), face };
}

export async function firstEdit(
  bot: Bot,
  goal: goals.Goal,
  policy: TerrainPolicy,
  signal: AbortSignal,
  skipped: ReadonlySet<string>,
): Promise<Edit | undefined> {
  const live = bot.pathfinder.movements;
  if (!(live instanceof NavigationMovements)) return;
  const from = bot.entity.position.floored();
  const plan = live.routePlanner();
  const available = footingMaterials.filter(
    (name) =>
      policy.stock(name) > 0 &&
      (bot.heldItem?.name === name || policy.equip(name)),
  );
  plan.countScaffoldingItems = () =>
    available.reduce((n, name) => n + policy.stock(name), 0);
  const supply = (at: Vec3) => available.find((name) => policy.place(at, name));
  plan.exclusionAreasBreak.push((b) =>
    !routeMaterial(b.name) ||
    !policy.dig(b.position) ||
    skipped.has(b.position.toString())
      ? 100
      : 0,
  );
  plan.exclusionAreasPlace.push((b) =>
    !air(b.name) || !supply(b.position) || skipped.has(b.position.toString())
      ? 100
      : 0,
  );
  // The world still shows air below a hypothetical placed step. Give the
  // following jump the height of that step, without changing world data.
  const get = plan.getBlock.bind(plan);
  plan.getBlock = (pos, dx, dy, dz) => {
    const block = get(pos, dx, dy, dz);
    // Only the proposal may plan an interaction. The live walker never
    // clicks a gate without rechecking permission at the threshold.
    // Model a closed iron door only in the proposal. The live walker sees
    // the actual collision until the server acknowledges the button pulse.
    if (
      block.name === "iron_door" &&
      block.getProperties().open === false &&
      (dy === 0 || dy === 1) &&
      Math.abs(dx) + Math.abs(dz) === 1 &&
      policy.use
    ) {
      const door = block.position.offset(0, -dy, 0);
      if (
        !skipped.has(door.toString()) &&
        buttonPassage(
          (p) => bot.blockAt(p, false),
          new Vec3(pos.x, pos.y, pos.z),
          door,
          (p) => !!policy.use?.(p),
        )
      ) {
        block.safe = true;
        block.physical = false;
        block.height = block.position.y;
        block.openable = dy === 0;
      }
    }
    if (isGate(block.name)) {
      const state = block.getProperties();
      block.openable =
        state.open === false &&
        state.powered === false &&
        !skipped.has(block.position.toString()) &&
        !!policy.use?.(block.position);
    }
    if (
      !dx &&
      !dz &&
      dy === -1 &&
      !block.physical &&
      "toPlace" in pos &&
      (pos as unknown as Move).toPlace.some((p) =>
        placement(p)?.at.equals(block.position),
      )
    ) {
      block.height = pos.y;
      block.physical = true;
    }
    return block;
  };
  const neighbors = plan.getNeighbors.bind(plan);
  plan.getNeighbors = (node) =>
    neighbors(node).filter((edge) => {
      // Some upstream edges add costs instead of excluding the cell.
      if (
        edge.toPlace.some((p) => {
          const q = placement(p);
          return (
            q &&
            (!supply(q.at) ||
              skipped.has(q.at.toString()) ||
              !air(bot.blockAt(q.at, false)?.name ?? ""))
          );
        })
      )
        return false;
      // Diagonal cuts may bypass the upstream break exclusions.
      for (const b of edge.toBreak) {
        if (b.x === node.x && b.z === node.z && b.y < node.y) return false;
        const block = bot.blockAt(vector(b), false);
        if (
          !block ||
          !routeMaterial(block.name) ||
          !policy.dig(block.position) ||
          skipped.has(block.position.toString())
        )
          return false;
        if (
          !/^(stone|dirt|grass_block|gravel|sand|granite|diorite|andesite|tuff|deepslate|netherrack)$/.test(
            block.name,
          )
        )
          edge.cost += 24;
      }
      return true;
    });
  for (const { result } of bot.pathfinder.getPathFromTo(
    plan,
    bot.entity.position,
    goal,
    { optimizePath: false, tickTimeout: 18, timeout: 1200 },
  )) {
    signal.throwIfAborted();
    // The generator also yields partial slices, omitted from its public type.
    if ((result.status as string) === "partial") {
      await yieldTurn();
      continue;
    }
    // A partial search is not authority to excavate towards a guessed goal.
    if (result.status !== "success") return;
    let previous = from;
    for (const step of result.path) {
      const cut = step.toBreak[0];
      const put = step.toPlace.map(placement).find(Boolean);
      if (cut || put) {
        const at = cut ? vector(cut) : put?.at;
        if (!at) continue;
        const state = bot.blockAt(at, false)?.stateId;
        if (state === undefined) return;
        const base = { at, state, from: previous };
        if (cut) {
          if (!canCutForTravel(bot, at)) {
            // Re-run without earthworks so even a long detour through the
            // entrance wins over cutting another block in the same wall.
            return firstEdit(
              bot,
              goal,
              {
                ...policy,
                dig: () => false,
                place: () => false,
                stock: () => 0,
              },
              signal,
              skipped,
            );
          }
          return { ...base, kind: "dig" } satisfies Edit;
        }
        const item = supply(at);
        if (put && item)
          return {
            ...base,
            kind: "place",
            item,
            face: put.face,
          } satisfies Edit;
        return;
      }
      for (const action of step.toPlace) {
        if (placement(action)) continue;
        const at = vector(action);
        const gate = bot.blockAt(at, false);
        if (
          gate &&
          (isGate(gate.name) || gate.name === "iron_door") &&
          policy.use?.(at)
        )
          return {
            kind: "gate",
            at,
            state: gate.stateId,
            from: previous,
          } satisfies Edit;
      }
      previous = vector(step);
    }
  }
}

// The ordinary walker owns door controls, swimming and arrival. Only the
// next edit is acted on. Every block change invalidates the rest of the path.
export async function navigate(
  bot: Bot,
  goal: goals.Goal,
  signal: AbortSignal,
  access: Access,
  walk: (goal: goals.Goal) => Promise<void>,
  perform: (edit: Edit, current: Access) => Promise<void>,
) {
  const skipped = new Set<string>();
  if (!(bot.pathfinder.movements instanceof NavigationMovements))
    return walk(goal);
  const dimension = bot.game.dimension;
  const current = () =>
    !signal.aborted && bot.health > 0 && bot.game.dimension === dimension
      ? access()
      : undefined;
  for (;;) {
    const policy = current();
    if (!policy) throw Error("Route cancelled");
    const edit = await firstEdit(bot, goal, policy, signal, skipped);
    if (!current()) throw Error("Route cancelled");
    if (!edit) return walk(goal);
    const { from, at } = edit;
    if (!bot.entity.position.floored().equals(from)) {
      await walk(new pathfinder.goals.GoalBlock(from.x, from.y, from.z));
    }
    if (!current() || !bot.entity.position.floored().equals(from))
      throw Error("Route approach changed");
    // Never cut out our own support, or undo a new step in the same trip.
    skipped.add(at.toString());
    if (at.equals(from.offset(0, -1, 0))) continue;
    if (bot.blockAt(at, false)?.stateId !== edit.state) continue;
    const threshold =
      edit.kind === "gate" && bot.blockAt(at, false)?.name === "iron_door";
    await perform(edit, current);
    if (threshold) {
      // Cross while the button is powered, before replanning a distant leg.
      if (!current()) throw Error("Route cancelled");
      const far = at.plus(at.minus(from));
      await walk(new pathfinder.goals.GoalBlock(far.x, far.y, far.z));
    }
  }
}
