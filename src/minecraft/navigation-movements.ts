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
  readonly hazards: readonly { x: number; z: number }[];
  readonly minimum: number;
}

export class NavigationMovements extends Movements {
  private gap: EscapeGap | undefined;
  // The executor runs its own search. Restrict water to the observed
  // crossing for this leg. An empty array requires a dry approach.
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
    let choices = super.getNeighbors(node);
    const crossing = this.crossing;
    if (crossing)
      choices = choices.filter((p) => {
        const at = new Vec3(p.x, p.y, p.z);
        const feet = this.getBlock(at, 0, 0, 0);
        if (!feet.liquid) return !this.getBlock(at, 0, -1, 0).liquid;
        return (
          feet.name === "water" &&
          !this.getBlock(at, 0, 1, 0).liquid &&
          crossing.some((q) => q.x === p.x && q.y === p.y && q.z === p.z)
        );
      });
    const guard = this.gap;
    if (!guard) return choices;
    // Check the closest point on each edge between block centres. A
    // diagonal shortcut may pass closer than either end of the step.
    return choices.filter((next) => {
      const dx = next.x - node.x,
        dz = next.z - node.z;
      const length2 = dx * dx + dz * dz;
      return guard.hazards.every((h) => {
        const x = node.x + 0.5 - h.x,
          z = node.z + 0.5 - h.z;
        const t = length2
          ? Math.max(0, Math.min(1, -(x * dx + z * dz) / length2))
          : 0;
        return Math.hypot(x + dx * t, z + dz * t) >= guard.minimum;
      });
    });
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
    this.infiniteLiquidDropdownDistance = false;
    this.scafoldingBlocks = [];
    this.canOpenDoors = true;
    this.openable.clear();
    for (const block of bot.registry.blocksArray) {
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
    // blocksToAvoid alone doesn't prevent using a solid hazard as a
    // landing surface. Deny both passage and support, including drops.
    if (unsafeSurface(block)) {
      block.safe = false;
      block.physical = false;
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
      // A diagonal can clip either adjacent floor before the player reaches
      // the next safe block, including the lip of a step up.
      if (
        unsafeSurface(
          this.getBlock(position, dx, destination.physical ? 0 : -1, dz),
        )
      )
        return;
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
