import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import {
  Movements,
  type Move,
  type PartiallyComputedPath,
  type SafeBlock,
  type XZCoordinates,
} from "mineflayer-pathfinder";
import { Vec3 } from "vec3";

const woodenDoorNames = new Set([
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
]);
const validDoorFacings = new Set(["north", "east", "south", "west"]);
const pathPointTolerance = 1e-6;
const collisionTolerance = 1e-6;
const supportedNativeWoodDoorLeaves = new Set([
  "0,0,0,0.1875,1,1",
  "0.8125,0,0,1,1,1",
  "0,0,0,1,1,0.1875",
  "0,0,0.8125,1,1,1",
]);

// Unloaded cells from the pathfinder have no name.
export const isGate = (name: unknown) =>
  typeof name === "string" && name.endsWith("_fence_gate");

export function isWoodenDoor(name: string) {
  return woodenDoorNames.has(name);
}

export function isHandOperableDoor(name: unknown): boolean {
  return (
    typeof name === "string" && name.endsWith("_door") && name !== "iron_door"
  );
}

/** Resolve either half of a door to the lower block used for interaction. */
export function handOperableDoorAt(bot: Bot, position: Vec3): Block | null {
  for (const offset of [0, -1]) {
    const block = bot.blockAt(position.offset(0, offset, 0));
    if (!block || !isHandOperableDoor(block.name)) continue;
    return block.getProperties().half === "upper"
      ? bot.blockAt(block.position.offset(0, -1, 0))
      : block;
  }
  return null;
}

export function closedDoorAt(bot: Bot, position: Vec3): Block | null {
  const door = handOperableDoorAt(bot, position);
  return door?.getProperties().open === false ? door : null;
}

/** Correct a fresh single-leaf open door waypoint before path assignment. */
export function correctOpenDoorPath(
  bot: Bot,
  result: PartiallyComputedPath,
): void {
  const { path } = result;
  if (
    path.length === 0 ||
    path.some(
      (node) =>
        node.toBreak.length > 0 ||
        node.toPlace.length > 0 ||
        !Number.isFinite(node.x) ||
        !Number.isFinite(node.y) ||
        !Number.isFinite(node.z),
    )
  )
    return;

  const width = bot.entity.width;
  if (!Number.isFinite(width) || width <= 0 || width >= 1) return;

  const corrections: { readonly node: Move; readonly point: Vec3 }[] = [];
  try {
    for (const node of path) {
      const observed = bot.blockAt(
        new Vec3(Math.floor(node.x), Math.floor(node.y), Math.floor(node.z)),
        false,
      );
      if (
        observed === null ||
        !(
          woodenDoorNames.has(observed.name) ||
          (observed.name === "iron_door" &&
            observed.getProperties().powered === true)
        )
      )
        continue;

      const observedPosition = observed.position;
      const observedProperties = observed.getProperties();
      if (
        observedProperties.half !== "lower" &&
        observedProperties.half !== "upper"
      )
        continue;
      const lowerPosition = observedPosition.offset(
        0,
        observedProperties.half === "upper" ? -1 : 0,
        0,
      );

      const upperPosition = lowerPosition.offset(0, 1, 0);
      const lower = bot.blockAt(lowerPosition, false);
      const upper = bot.blockAt(upperPosition, false);
      if (
        lower === null ||
        upper === null ||
        lower.name !== observed.name ||
        upper.name !== observed.name ||
        !samePoint(lower.position, lowerPosition) ||
        !samePoint(upper.position, upperPosition)
      )
        continue;

      const lowerState = lower.getProperties();
      const upperState = upper.getProperties();
      const shape = lower.shapes[0];
      const upperShape = upper.shapes[0];
      if (
        lower.shapes.length !== 1 ||
        upper.shapes.length !== 1 ||
        shape === undefined ||
        upperShape === undefined ||
        !supportedNativeWoodDoorLeaves.has(shape.join(",")) ||
        shape.join(",") !== upperShape.join(",") ||
        lowerState.half !== "lower" ||
        upperState.half !== "upper" ||
        lowerState.open !== true ||
        upperState.open !== true ||
        lowerState.facing !== upperState.facing ||
        lowerState.hinge !== upperState.hinge ||
        lowerState.powered !== upperState.powered ||
        typeof lowerState.facing !== "string" ||
        !validDoorFacings.has(lowerState.facing) ||
        (lowerState.hinge !== "left" && lowerState.hinge !== "right")
      )
        continue;

      const topPoint = new Vec3(
        lower.position.x + 0.25 + (shape[0] + shape[3]) / 4,
        lower.position.y + 1,
        lower.position.z + 0.25 + (shape[2] + shape[5]) / 4,
      );
      if (!samePoint(node, topPoint)) continue;

      const halfWidth = width / 2;
      const thinAxis = shape[3] - shape[0] < 0.25 ? "x" : "z";
      const leafMinimum = thinAxis === "x" ? shape[0] : shape[2];
      const leafMaximum = thinAxis === "x" ? shape[3] : shape[5];
      const freeMinimum =
        leafMinimum <= pathPointTolerance
          ? leafMaximum + halfWidth + collisionTolerance
          : halfWidth;
      const freeMaximum =
        leafMaximum >= 1 - pathPointTolerance
          ? leafMinimum - halfWidth - collisionTolerance
          : 1 - halfWidth;
      if (freeMinimum >= freeMaximum) continue;

      const offset = (freeMinimum + freeMaximum) / 2;
      const feetPoint =
        thinAxis === "x"
          ? lower.position.offset(offset, 0, 0.5)
          : lower.position.offset(0.5, 0, offset);
      corrections.push({ node, point: feetPoint });
    }
  } catch {
    // Stale or unavailable block observations leave the path unchanged.
    return;
  }

  for (const { node, point } of corrections) {
    node.x = point.x;
    node.y = point.y;
    node.z = point.z;
  }
}

function samePoint(
  first: { readonly x: number; readonly y: number; readonly z: number },
  second: { readonly x: number; readonly y: number; readonly z: number },
): boolean {
  return [first.x - second.x, first.y - second.y, first.z - second.z].every(
    (difference) => Math.abs(difference) <= pathPointTolerance,
  );
}

const unsafeFooting = new Set([
  "magma_block",
  "cactus",
  "sweet_berry_bush",
  "wither_rose",
  "powder_snow",
  "pointed_dripstone",
  "fire",
  "soul_fire",
  "lava",
  "cobweb",
  "web",
]);

function unsafeSurface(block: SafeBlock): boolean {
  return (
    unsafeFooting.has(block.name) ||
    ((block.name === "campfire" || block.name === "soul_campfire") &&
      block.getProperties().lit === true)
  );
}

/** Walk-only navigation that can use ordinary doors without creating blocks. */
export interface EscapeGap {
  readonly hazards: readonly { x: number; z: number; minimum?: number }[];
  readonly minimum: number;
}

export class NavigationMovements extends Movements {
  private canUseGate?: (at: Vec3) => boolean;
  private gap: EscapeGap | undefined;
  // Prefer the selected bank on replans but allow another crossing.
  private crossing?: readonly { x: number; y: number; z: number }[];
  public limitWater(cells: readonly { x: number; y: number; z: number }[]) {
    this.crossing = cells;
    const marker = () => 0;
    this.exclusionAreasStep.push(marker);
    return () => {
      if (this.crossing === cells) delete this.crossing;
      const i = this.exclusionAreasStep.indexOf(marker);
      if (i >= 0) this.exclusionAreasStep.splice(i, 1);
    };
  }

  public maintainGap(gap: EscapeGap) {
    this.gap = gap;
    // Exclusion hooks disable pathfinder's optional path shortcutting.
    const marker = () => 0;
    this.exclusionAreasStep.push(marker);
    return () => {
      if (this.gap === gap) this.gap = undefined;
      const i = this.exclusionAreasStep.indexOf(marker);
      if (i >= 0) this.exclusionAreasStep.splice(i, 1);
    };
  }

  public override getNeighbors(node: Move): Move[] {
    const choices = super.getNeighbors(node);
    const guard = this.gap;
    const crossing = this.crossing;
    for (const next of choices) {
      const at = new Vec3(next.x, next.y, next.z);
      const feet = this.getBlock(at, 0, 0, 0);
      const floor = this.getBlock(at, 0, -1, 0);
      const head = this.getBlock(at, 0, 1, 0);
      const dx = next.x - node.x,
        dz = next.z - node.z;
      // Price the actual edge, including both lips of a diagonal. Never
      // change collision or support in order to express a preference.
      if (
        unsafeSurface(feet) ||
        unsafeSurface(head) ||
        unsafeSurface(floor) ||
        (dx &&
          dz &&
          (unsafeSurface(this.getBlock(at, -dx, -1, 0)) ||
            unsafeSurface(this.getBlock(at, 0, -1, -dz)) ||
            // A thorn at foot height catches a diagonal corner even
            // when the floor and both endpoints are harmless.
            unsafeSurface(this.getBlock(at, -dx, 0, 0)) ||
            unsafeSurface(this.getBlock(at, 0, 0, -dz))))
      )
        next.cost += 12;
      // Near the edge of the takeoff block a diagonal jump can catch
      // the player's head on either flank. Prefer taking the clear step
      // first, but retain the diagonal if there is no short alternative.
      if (
        dx &&
        dz &&
        next.y === node.y + 1 &&
        (this.getBlock(at, -dx, 1, 0).physical ||
          this.getBlock(at, 0, 1, -dz).physical)
      )
        next.cost += 3;
      if (
        crossing &&
        (feet.liquid || floor.liquid) &&
        !(
          feet.name === "water" &&
          !head.liquid &&
          crossing.some(
            (q) => q.x === next.x && q.y === next.y && q.z === next.z,
          )
        )
      )
        next.cost += 8;
      if (!guard) continue;
      const length2 = dx * dx + dz * dz;
      // Distance at the closest point of the edge, not just the endpoints.
      if (
        guard.hazards.some((h) => {
          const x = node.x + 0.5 - h.x,
            z = node.z + 0.5 - h.z;
          const t = length2
            ? Math.max(0, Math.min(1, -(x * dx + z * dz) / length2))
            : 0;
          return (
            Math.hypot(x + dx * t, z + dz * t) <
            Math.max(guard.minimum, h.minimum ?? 0)
          );
        })
      )
        next.cost += 8;
    }
    // Allow an open water landing below a ledge, never a long drop
    // onto solid ground, lava, or into a submerged passage.
    return choices.filter((next) => {
      if (node.y - next.y <= this.maxDropDown) return true;
      const p = new Vec3(next.x, next.y, next.z);
      return (
        this.getBlock(p, 0, 0, 0).name === "water" &&
        ["air", "cave_air"].includes(this.getBlock(p, 0, 1, 0).name)
      );
    });
  }

  // Only used to compute a proposal. Never install these movements on the
  // live pathfinder: it would dispatch edits without our per-action checks.
  public routePlanner(canUseGate?: (at: Vec3) => boolean) {
    const copy = new NavigationMovements(this.bot);
    copy.exclusionAreasStep = [...this.exclusionAreasStep];
    if (this.gap) copy.gap = this.gap;
    if (this.crossing) copy.crossing = this.crossing;
    if (canUseGate) copy.canUseGate = canUseGate;
    copy.canDig = true;
    copy.digCost = 4;
    copy.placeCost = 5;
    return copy;
  }

  public constructor(bot: Bot) {
    super(bot);
    // Mineflayer charges this on departure from a liquid cell (including
    // diagonals), never on a bridge deck. Keep swimming possible. The JS
    // option is omitted from the upstream TypeScript declarations.
    Object.assign(this, { liquidCost: 5 });
    this.canDig = false;
    this.allow1by1towers = false;
    this.allowParkour = false;
    this.allowSprinting = false;
    this.maxDropDown = 2;
    this.infiniteLiquidDropdownDistance = true;
    this.scafoldingBlocks = [];
    this.canOpenDoors = true;
    this.openable.clear();
    for (const block of bot.registry.blocksArray) {
      if (unsafeFooting.has(block.name)) this.blocksToAvoid.delete(block.id);
      if (isHandOperableDoor(block.name)) this.openable.add(block.id);
    }
  }

  public override getBlock(
    position: Vec3,
    dx: number,
    dy: number,
    dz: number,
  ): SafeBlock {
    const block = super.getBlock(position, dx, dy, dz);
    // The walker must see the real collision until the server confirms
    // opening. Only an isolated route proposal can plan a gate interaction.
    if (this.canUseGate && isGate(block.name)) {
      const state = block.getProperties();
      block.openable =
        state.open === false &&
        state.powered === false &&
        this.canUseGate(block.position);
      return block;
    }
    if (
      !isHandOperableDoor(block.name) &&
      !(
        block.name === "iron_door" &&
        block.getProperties().open === true &&
        block.getProperties().powered === true
      )
    )
      return block;
    // The pathfinder must plan through both door halves. It interacts only
    // with a closed door; activating an open door would close the passage.
    block.safe = true;
    block.physical = false;
    // Door collision shapes describe the leaf, not a floor to climb onto.
    block.height = block.position.y;
    block.openable = block.getProperties().open !== true;
    return block;
  }

  public override getLandingBlock(node: Move, dir: XZCoordinates): SafeBlock {
    // The upstream solid-ground check measures to the support block.
    // A two-block descent puts feet at -2 but the support at -3.
    // Keep vertical digging, water and ordinary steps on the original path.
    if (this.maxDropDown === 2 && (dir.x || dir.z)) {
      const from = new Vec3(node.x, node.y, node.z);
      const feet = this.getBlock(from, dir.x, -2, dir.z);
      if (feet.safe && !feet.physical && !feet.liquid && !unsafeSurface(feet)) {
        const floor = this.getBlock(from, dir.x, -3, dir.z);
        if (
          floor.physical &&
          // Do not propose a scaffold just to climb a wall and drop
          // off the far side. Re-evaluate after a real placement instead.
          (!this.canDig ||
            node.remainingBlocks === this.countScaffoldingItems()) &&
          !unsafeSurface(floor) &&
          floor.shapes.some((box) => box.join(",") === "0,0,0,1,1,1") &&
          this.exclusionStep(feet) < 100 &&
          [-1, 0, 1].every((dy) => {
            const b = this.getBlock(from, dir.x, dy, dir.z);
            return b.safe && !b.physical && !b.liquid && !unsafeSurface(b);
          })
        )
          return feet;
      }
    }
    return super.getLandingBlock(node, dir);
  }

  public override getMoveDiagonal(
    node: Move,
    dir: XZCoordinates,
    neighbors: Move[],
  ): void {
    const position = new Vec3(node.x, node.y, node.z);
    const destination = this.getBlock(position, dir.x, 0, dir.z);
    for (const [dx, dz] of [
      [dir.x, 0],
      [0, dir.z],
    ] as const) {
      if (!destination.physical) {
        // The upstream planner permits a diagonal when either side is clear.
        // A player-sized body cannot cut through the corner of the blocked side.
        for (const dy of [0, 1]) {
          const side = this.getBlock(position, dx, dy, dz);
          if (!side.safe || side.physical) return;
        }
      }
    }
    super.getMoveDiagonal(node, dir, neighbors);
  }
}
