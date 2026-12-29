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
) {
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
    !policy.dig(b.position) || skipped.has(b.position.toString()) ? 100 : 0,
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
      // Prefer modifying rock and soil over dismantling a built structure.
      for (const b of edge.toBreak) {
        if (b.x === node.x && b.z === node.z && b.y < node.y) return false;
        const block = bot.blockAt(vector(b), false);
        if (
          !block ||
          isGate(block.name) ||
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
        if (cut) return { ...base, kind: "dig" } satisfies Edit;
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
        if (gate && isGate(gate.name) && policy.use?.(at))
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
    await perform(edit, current);
  }
}
