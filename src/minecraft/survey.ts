import { animalInfo, fleece } from "../decision/animal-conservation.js";
import { chestDisplay, chestMate } from "./chest-display.js";
import { watchFootfalls } from "./footfalls.js";
import {
  unoccludedToEntity,
  visibleRepairFace,
  visibleWorkBlockCenter,
  visibleTop,
  visibleIronFace,
  oreFaceFrom,
  visibleOreFace,
} from "./player-body-observation.js";
import { observedRain } from "./weather.js";
import { displayBoxes, displayForm, layerOf, layers } from "./display-block.js";
import {
  timberRadius,
  timberRoute,
  treeSoil,
  type TimberReport,
} from "./timber.js";
import { indoors, hutDoor } from "./indoor-doors.js";
import { findBlocksByName } from "./block-search.js";
import { networkBlockLight } from "./block-light.js";
import { isHostileEntity } from "../decision/hostile-classification.js";
import { createHash } from "node:crypto";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { z } from "zod";
import { sameMinecraftIdentity } from "../domain/minecraft-identity.js";

export interface Point {
  x: number;
  y: number;
  z: number;
}
export const point = ({ x, y, z }: Point): Point => ({ x, y, z });
export const key = ({ x, y, z }: Point) => `${x},${y},${z}`;
const tile = z
  .object({
    x: z.coerce.number().int().min(-30000000).max(30000000),
    z: z.coerce.number().int().min(-30000000).max(30000000),
    cut: z.coerce.number().int().min(-48).max(48),
    layers: z
      .string()
      .length(layers.length)
      .regex(/^[012]+$/u)
      .optional(),
    detail: z.literal("1").optional(),
    rev: z.string().max(24).optional(),
  })
  .strict();
export const isAir = (name: string) =>
  ["air", "cave_air", "void_air"].includes(name);
const facility =
  /chest$|barrel$|furnace$|crafting_table$|_bed$|_door$|lever$|_button$|shulker_box$/u;
const danger =
  /lava|fire$|magma_block|powder_snow|cactus|wither_rose|berry_bush/u;
// Registry categories include passive, ambient and aquatic mobs. Keep UUIDs,
// usernames, custom display text and entity metadata out of dashboard frames.
export const npcTypes = new Set([
  "mob",
  "animal",
  "hostile",
  "living",
  "ambient",
  "water_creature",
  "passive",
  "water_ambient",
  "creature",
  "monster",
  "npc",
]);
function appearance(b: Bot, e: Bot["entity"]) {
  if (isItem(e)) {
    try {
      // Retain the canonical registry name only, never custom text or NBT.
      const item = e.getDroppedItem();
      const drop = item && b.registry.items[item.type]?.name;
      return drop ? { drop } : {};
    } catch {
      // Metadata may arrive after the entity.
      return {};
    }
  }
  const normal = b.registry.entitiesByName[e.name ?? ""]?.height;
  const scale =
    normal && e.height > 0 ? Math.max(0.35, Math.min(4, e.height / normal)) : 1;
  return {
    ...(normal ? { height: Math.round(normal * scale * 100) / 100 } : {}),
    ...(Number.isFinite(e.yaw)
      ? { yaw: (Math.round((e.yaw * 16) / Math.PI) * Math.PI) / 16 }
      : {}),
    ...(Math.abs(scale - 1) > 0.12
      ? { scale: Math.round(scale * 20) / 20 }
      : {}),
  };
}
function isItem(e: { type: string; name?: string | undefined }) {
  return e.type === "item" || e.name === "item";
}
const slabHeight = 54;
export interface Slab {
  height: number;
  x: number;
  y: number;
  z: number;
  side: number;
  stride: number;
  rle: boolean;
  palette: (string | null)[];
  data: string;
  models: Record<
    number,
    {
      layer: number;
      form?: ReturnType<typeof displayForm>;
      boxes?: NonNullable<ReturnType<typeof displayBoxes>>;
    }
  >;
}
const offsets = Array.from({ length: 35 * 35 }, (_, i) => ({
  x: ((i % 35) - 17) * 16,
  z: (Math.floor(i / 35) - 17) * 16,
})).sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z);
interface Landmarks {
  home?: Point | undefined;
  bed?: Point | undefined;
  respawn?: Point | undefined;
}
export type ApproachResult = "covered" | "unshielded" | "otherRisk" | "clear";
type ApproachObserver = (target: Point, result: ApproachResult) => void;
export const storageRadius = 96;

export class Survey {
  private approachObserver: ApproachObserver | undefined;

  // Observe only the decision currently being evaluated. Never retain
  // a destination, entity or callback between decision cycles.
  observeApproaches<T>(observe: ApproachObserver, decide: () => T): T {
    const previous = this.approachObserver;
    this.approachObserver = observe;
    try {
      return decide();
    } finally {
      this.approachObserver = previous;
    }
  }

  private landmarks: Landmarks = {};
  private persist: ((value: Landmarks) => void) | undefined;
  private spawnPoint: Point | undefined;
  private nextBase = 0;
  private sleptAt = 0;
  useLandmarks(known: Landmarks | undefined, persist: (v: Landmarks) => void) {
    this.landmarks = { ...known };
    this.persist = persist;
  }
  private remember(update: Landmarks) {
    this.landmarks = { ...this.landmarks, ...update };
    this.persist?.(this.landmarks);
  }
  private locations(b: Bot) {
    if (b !== this.watched) return {};
    const here = b.entity.position.floored();
    let rock = 0;
    for (let n = 2; n < 13; n++) {
      const name = b.blockAt(here.offset(0, n, 0), false)?.name;
      if (
        name &&
        /^(?:stone|deepslate|granite|andesite|diorite|calcite|tuff|dirt|gravel|grass_block|netherrack|.*_ore)$/u.test(
          name,
        )
      )
        rock++;
    }
    const overworld = b.game.dimension === "overworld";
    const now = Date.now();
    if (overworld && now >= this.nextBase) {
      this.nextBase = now + 12000;
      const home = this.landmarks.home;
      const block = home && b.blockAt(new Vec3(home.x, home.y, home.z), false);
      if (!home || (block && !["chest", "barrel"].includes(block.name))) {
        const next = this.baseChests()[0];
        if (home || next) this.remember({ home: next });
      }
      const bed = this.landmarks.bed;
      if (bed) {
        const cell = b.blockAt(new Vec3(bed.x, bed.y, bed.z), false);
        if (cell && !cell.name.endsWith("_bed"))
          this.remember({ bed: undefined });
      }
    }
    const sleeping = b.isSleeping;
    const place = sleeping ? this.bedAt(b) : undefined;
    if (
      sleeping &&
      place &&
      overworld &&
      (!this.landmarks.bed || key(this.landmarks.bed) !== key(place.head))
    )
      this.remember({ bed: place.head });
    return {
      sleeping,
      bedPose: place,
      justSlept: !sleeping && now - this.sleptAt < 3800,
      underground: rock >= 3,
      landmarks: overworld
        ? { ...this.landmarks, spawn: this.spawnPoint }
        : undefined,
    };
  }
  private bedAt(bot: Bot) {
    const p = bot.entity.position.floored();
    for (const y of [0, -1, 1]) {
      const cell = bot.blockAt(p.offset(0, y, 0));
      if (!cell?.name.endsWith("_bed")) continue;
      const props = cell.getProperties();
      const yaw = {
        north: 0,
        east: -Math.PI / 2,
        south: Math.PI,
        west: Math.PI / 2,
      }[String(props.facing)];
      if (yaw === undefined) continue;
      const head =
        props.part === "head"
          ? cell.position
          : cell.position.offset(
              -Math.round(Math.sin(yaw)),
              0,
              -Math.round(Math.cos(yaw)),
            );
      return { head: point(head), yaw };
    }
  }
  private watched?: Bot;
  private tiles = new Map<
    string,
    { column: object; slab: Slab; dimension: string }
  >();
  watch(bot: Bot) {
    this.watched = bot;
    this.nextBase = 0;
    this.sleptAt = 0;
    this.spawnPoint = undefined;
    let died = false;
    bot.on("death", () => {
      died = true;
    });
    bot.on("spawn", () => {
      if (this.watched !== bot || !died) return;
      died = false;
      if (bot.game.dimension === "overworld")
        this.remember({ respawn: point(bot.entity.position.floored()) });
    });
    bot.on("game", () => {
      const spawn = bot.spawnPoint;
      if (
        this.watched === bot &&
        bot.game.dimension === "overworld" &&
        (spawn.x || spawn.y || spawn.z)
      )
        this.spawnPoint = point(spawn);
    });
    bot.on("spawnReset", () => {
      if (this.watched === bot) this.remember({ bed: undefined });
    });
    bot.on("sleep", () => {
      if (this.watched !== bot) return;
      this.sleptAt = Date.now();
      const pose = this.bedAt(bot);
      if (pose && bot.game.dimension === "overworld")
        this.remember({ bed: pose.head });
    });
    this.tiles.clear();
    const invalidate = (p: Vec3) => {
      if (this.watched === bot)
        this.tiles.delete(
          [Math.floor(p.x / 16) * 16, Math.floor(p.z / 16) * 16].join(","),
        );
    };
    bot.on("blockUpdate", (_before, after) => invalidate(after.position));
    bot.on("chunkColumnLoad", invalidate);
    bot.on("chunkColumnUnload", invalidate);
  }
  private path: Point[] = [];
  constructor(
    private readonly current: () => Bot,
    private readonly owner: string,
    private readonly oxygen: () => number | null = () => null,
  ) {}
  hutDoor(p: Point) {
    return hutDoor(this.current(), new Vec3(p.x, p.y, p.z));
  }
  roadSite(p: Point) {
    const bot = this.current(),
      center = new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5);
    const state = bot.blockAt(center, false)?.getProperties();
    const busy = Object.values(bot.entities).some(
      (e) =>
        e !== bot.entity &&
        e.isValid &&
        !isItem(e) &&
        e.position.distanceTo(center) <
          (isHostileEntity(e.name ?? "", e.type, bot.registry, e.metadata)
            ? 10
            : 2.1),
    );
    return {
      busy,
      facing: state?.facing,
      half: state?.half,
      shape: state?.shape,
    };
  }
  watchFootfalls() {
    return watchFootfalls(this.current());
  }
  route(path: readonly Point[]) {
    this.path = path.slice(0, 96).map(point);
  }
  block(p: Point) {
    const b = this.current();
    const { minY, height } = b.game as typeof b.game & {
      minY: number;
      height: number;
    };
    if (p.y < minY || p.y >= minY + height) return null;
    const v = new Vec3(p.x, p.y, p.z);
    const column = b.world.getColumnAt(v) as unknown as
      { getBlockType(p: Vec3): number } | undefined;
    if (!column) return null;
    v.x &= 15;
    v.z &= 15;
    return b.registry.blocks[column.getBlockType(v)]?.name ?? null;
  }
  thunderstorm() {
    const b = this.current();
    return observedRain(b) !== false && b.thunderState > 0;
  }
  // Daylight is temporary. Only the light emitted by blocks remains at night.
  blockLight(p: Point) {
    return networkBlockLight(
      this.current().world.getColumnAt(new Vec3(p.x, p.y, p.z)),
      p,
    );
  }
  // Project a standing player's view before committing to a repair route.
  // The body independently validates reach and support from the actual eye.
  repairFace(feet: Point, p: Point) {
    const bot = this.current();
    const eye = new Vec3(feet.x, feet.y + 1.62, feet.z);
    const target = new Vec3(p.x, p.y, p.z);
    for (const delta of [
      new Vec3(0, -1, 0),
      new Vec3(1, 0, 0),
      new Vec3(-1, 0, 0),
      new Vec3(0, 0, 1),
      new Vec3(0, 0, -1),
      new Vec3(0, 1, 0),
    ]) {
      const support = target.plus(delta);
      if (bot.blockAt(support, false)?.boundingBox !== "block") continue;
      if (visibleRepairFace(bot, eye, support, delta.scaled(-1))) return true;
    }
    return false;
  }
  onGround() {
    return this.current().entity.onGround;
  }
  visibleFloor(p: Point, surface = false) {
    const bot = this.current();
    const floor = bot.blockAt(new Vec3(p.x, p.y - 1, p.z), false);
    if (floor?.boundingBox !== "block") return false;
    if (!surface)
      return bot.canSeeBlock(floor) || visibleWorkBlockCenter(bot, floor);
    if (visibleTop(bot, floor.position)) return true;
    // A torch can occlude the centre of its support. Accept only a
    // separate unobstructed ray whose first hit is still the same floor.
    if (bot.blockAt(new Vec3(p.x, p.y, p.z), false)?.name !== "torch")
      return false;
    return [0.18, 0.82].some((x) =>
      [0.18, 0.82].some((z) => visibleTop(bot, floor.position, x, z)),
    );
  }
  // Reject a risky return corridor, without using occluded mobs as attack targets.
  safeApproach(
    p: Point,
    purpose: "travel" | "rest" | "supply" | "ascent" = "travel",
  ) {
    const b = this.current(),
      a = b.entity.position;
    const dx = p.x - a.x,
      dy = p.y - a.y,
      dz = p.z - a.z;
    const length = dx * dx + dy * dy + dz * dz;
    const sight = { covered: false, unshielded: false };
    const allowed = !Object.values(b.entities).some((e) => {
      if (
        e.health === 0 ||
        !isHostileEntity(e.name ?? "", e.type, b.registry, e.metadata)
      )
        return false;
      const x = e.position.x - a.x,
        y = e.position.y - a.y,
        z = e.position.z - a.z;
      const t = Math.max(
        0,
        Math.min(1, (x * dx + y * dy + z * dz) / (length || 1)),
      );
      const reach = /^(skeleton|stray|drowned|pillager|bogged)$/u.test(
        e.name ?? "",
      )
        ? 16
        : 8;
      const separation = Math.hypot(x - dx * t, y - dy * t, z - dz * t);
      if (separation >= reach) return false;
      // Only the return planner checks every intervening step as well as
      // the destination. Distant archers still require both rays to be blocked.
      const ascent =
        purpose === "ascent" && dy > 0 && reach === 16 && separation >= 8;
      // An underground archer may already be within range at departure.
      // Permit travel only out of its range, without moving closer. For
      // local work the same solid cover must extend to the destination.
      const below = e.position.y <= Math.min(a.y, p.y) - 2;
      // A repair target may be the bottom of a crater. It isn't the
      // player's standing elevation. Keep both ray checks down to its floor.
      const lowerWork =
        (purpose === "supply" || purpose === "ascent") &&
        e.position.y <= a.y - 2 &&
        p.y > e.position.y;
      // A distant field can be below the cellar. Only a receding shooter
      // can use this exception, and only after checking the covered descent.
      const descending =
        purpose === "supply" &&
        reach === 16 &&
        e.position.y <= a.y - 2 &&
        p.y <= e.position.y &&
        x * dx + y * dy + z * dz <= 0 &&
        Math.hypot(x - dx, y - dy, z - dz) > reach + 2;
      const leaving =
        reach === 16 &&
        below &&
        x * dx + y * dy + z * dz <= 0 &&
        Math.hypot(x - dx, y - dy, z - dz) >= reach;
      if (
        (purpose === "travel" && !leaving) ||
        length > (purpose === "rest" ? 8 ** 2 : 56 ** 2) ||
        (!below &&
          !lowerWork &&
          !ascent &&
          !descending &&
          e.position.y <= Math.max(a.y, p.y) + 6)
      )
        return true;
      const steps = Math.max(1, Math.ceil(Math.sqrt(length)));
      const source = e.position.offset(0, e.height * 0.85, 0);
      for (let i = 0; i <= steps; i++) {
        const f = i / steps;
        for (const h of [0.35, 1.62]) {
          const point = a.offset((dx + 0.5) * f, dy * f + h, (dz + 0.5) * f);
          const ray = point.minus(source);
          if ((leaving || descending) && ray.norm() > reach + 2) continue;
          if (descending && a.y + dy * f < e.position.y + 2) return true;
          const reachToPoint = ray.norm() - 0.1;
          if (
            !b.world.raycast(source, ray.normalize(), reachToPoint, (block) =>
              block.shapes.some(
                ([x0, y0, z0, x1, y1, z1]) =>
                  x0 === 0 &&
                  y0 === 0 &&
                  z0 === 0 &&
                  x1 === 1 &&
                  y1 === 1 &&
                  z1 === 1,
              ),
            )
          ) {
            if (reach === 16) sight.unshielded = true;
            return true;
          }
          if (reach === 16) sight.covered = true;
        }
      }
      return false;
    });
    this.approachObserver?.(
      p,
      allowed
        ? sight.covered
          ? "covered"
          : "clear"
        : sight.unshielded
          ? "unshielded"
          : "otherRisk",
    );
    return allowed;
  }
  beds() {
    const b = this.current();
    const threats = Object.values(b.entities).filter((e) =>
      isHostileEntity(e.name ?? "", e.type, b.registry, e.metadata),
    );
    return findBlocksByName(b, {
      matchesName: (name) => name.endsWith("_bed"),
      matchesBlock: (block) => block.getProperties().part === "head",
      maxDistance: 96,
      count: 192,
    }).flatMap((p) => {
      const bed = b.blockAt(p);
      if (!bed) return [];
      const props = bed.getProperties();
      const offset = {
        north: [0, 1],
        south: [0, -1],
        east: [-1, 0],
        west: [1, 0],
      }[String(props.facing)];
      if (!offset) return [];
      const foot = p.offset(offset[0] ?? 0, 0, offset[1] ?? 0);
      const lower = b.blockAt(foot);
      if (
        lower?.name !== bed.name ||
        lower.getProperties().part !== "foot" ||
        lower.getProperties().facing !== props.facing
      )
        return [];
      return [
        {
          head: point(p),
          foot: point(foot),
          indoor: indoors(b, p) && indoors(b, foot),
          occupied:
            String(props.occupied) === "true" ||
            String(lower.getProperties().occupied) === "true",
          unsafe: threats.some(
            (e) =>
              Math.abs(e.position.x - p.x - 0.5) <= 8.5 &&
              Math.abs(e.position.z - p.z - 0.5) <= 8.5 &&
              Math.abs(e.position.y - p.y) <= 6,
          ),
        },
      ];
    });
  }
  chestDisplay(p: Point) {
    return chestDisplay(this.current(), p);
  }
  chestMate(p: Point): Point | undefined {
    return chestMate(this.current(), p);
  }
  baseChests(recoveryHome?: Point) {
    const bot = this.current();
    const stores = findBlocksByName(bot, {
      matchesName: (name) => name === "chest" || name === "barrel",
      maxDistance: storageRadius,
      spherical: true,
      count: 48,
    });
    // Check each storage neighbourhood independently. A dense bedroom at
    // spawn must not crowd the crafting tables out of a global anchor list.
    return stores
      .filter(
        (p) =>
          (recoveryHome !== undefined &&
            Math.hypot(
              p.x - recoveryHome.x,
              p.y - recoveryHome.y,
              p.z - recoveryHome.z,
            ) <= 8 &&
            Math.abs(p.y - recoveryHome.y) <= 3) ||
          findBlocksByName(bot, {
            point: p,
            matchesName: (n) => n.endsWith("_bed") || n === "crafting_table",
            maxDistance: 16,
            count: 1,
            matchesBlock: (b) => Math.abs(b.position.y - p.y) <= 5,
          }).length > 0,
      )
      .map(point);
  }
  exposedStone() {
    const b = this.current(),
      origin = b.entity.position;
    // Only take the exposed side of a natural outcrop. Never dig the walking
    // surface or the ceiling, or a wall next to finished materials.
    return findBlocksByName(b, {
      matchesName: (n) => n === "stone",
      maxDistance: 30,
      elevation: { min: Math.floor(origin.y), max: Math.floor(origin.y) + 2 },
      count: 8,
      matchesBlock: (block) => {
        const p = block.position;
        const sides = [
          p.offset(0, 1, 0),
          p.offset(0, -1, 0),
          p.offset(1, 0, 0),
          p.offset(-1, 0, 0),
          p.offset(0, 0, 1),
          p.offset(0, 0, -1),
        ].map((q) => b.blockAt(q)?.name ?? "");
        return (
          sides[1] === "stone" &&
          sides.slice(2).some(isAir) &&
          sides.some(
            (name) =>
              name === "dirt" ||
              name === "grass_block" ||
              name === "granite" ||
              name === "andesite" ||
              name === "diorite",
          ) &&
          sides.every((name) =>
            /^(?:air|cave_air|stone|andesite|diorite|granite|grass_block|dirt)$/u.test(
              name,
            ),
          ) &&
          b.canSeeBlock(block)
        );
      },
    }).map(point);
  }
  diamondSites() {
    const b = this.current();
    return findBlocksByName(b, {
      matchesName: (n) => n === "diamond_ore" || n === "deepslate_diamond_ore",
      maxDistance: 48,
      spherical: true,
      count: 16,
      matchesBlock: (block) =>
        b.canSeeBlock(block) || !!visibleOreFace(b, block),
    }).map(point);
  }
  herd() {
    const bot = this.current();
    let danger = false;
    const animals = Object.values(bot.entities).flatMap((e) => {
      if (!e.isValid || e.health === 0 || !e.name || !e.uuid) return [];
      const range = e.position.distanceTo(bot.entity.position);
      if (
        range <= 12 &&
        isHostileEntity(e.name, e.type, bot.registry, e.metadata) &&
        unoccludedToEntity(bot, e)
      )
        danger = true;
      if (!["cow", "sheep", "chicken", "pig"].includes(e.name)) return [];
      const info = animalInfo(bot, e);
      if (!info) return [];
      return [
        {
          ...info,
          ...(e.name === "sheep" ? { fleece: fleece(bot, e) } : {}),
          id: e.id,
          uuid: e.uuid,
          name: e.name,
          position: point(e.position),
          height: e.height,
          close: range <= 3.1 && unoccludedToEntity(bot, e),
        },
      ];
    });
    return { animals, danger };
  }
  riverCell(p: Point) {
    const b = this.current(),
      v = new Vec3(p.x, p.y - 1, p.z);
    const floor = b.blockAt(v, false);
    if (!floor) return;
    const space = [1, 2].every((d) =>
      isAir(b.blockAt(v.offset(0, d, 0), false)?.name ?? ""),
    );
    if (floor.name === "water")
      return space && Number(floor.getProperties().level) === 0
        ? "water"
        : "rough";
    if (
      space &&
      floor.boundingBox === "block" &&
      !danger.test(floor.name) &&
      !facility.test(floor.name) &&
      floor.shapes.some((a) => a[4] === 1)
    )
      return "bank";
    return "blocked";
  }
  boats() {
    const bot = this.current();
    return {
      riding: (bot.entity.vehicle as Bot["entity"] | null)?.id,
      nearby: Object.values(bot.entities).flatMap((e) =>
        e.isValid &&
        e.name?.endsWith("_boat") &&
        e.position.distanceTo(bot.entity.position) < 7
          ? [
              {
                id: e.id,
                uuid: e.uuid,
                name: e.name,
                position: point(e.position),
                occupied: e.passengers.length > 0,
              },
            ]
          : [],
      ),
    };
  }
  craftingTables() {
    return findBlocksByName(this.current(), {
      matchesName: (name) => name === "crafting_table",
      maxDistance: 128,
      spherical: true,
      count: 16,
    }).map(point);
  }
  oreVisibleFrom(stand: Point, target: Point) {
    const bot = this.current();
    const block = bot.blockAt(new Vec3(target.x, target.y, target.z), false);
    return (
      !!block &&
      !!oreFaceFrom(bot, block, new Vec3(stand.x + 0.5, stand.y, stand.z + 0.5))
    );
  }
  ironSites(acceptOre?: (p: Point, name: string) => boolean) {
    const b = this.current();
    const furnaces = acceptOre
      ? []
      : findBlocksByName(b, {
          matchesName: (n) => n === "furnace" || n === "blast_furnace",
          maxDistance: 64,
          spherical: true,
          count: 8,
        });
    const ores = findBlocksByName(b, {
      matchesName: (n) => n === "iron_ore" || n === "deepslate_iron_ore",
      maxDistance: 48,
      spherical: true,
      count: 64,
      matchesBlock: (block) =>
        (b.canSeeBlock(block) || !!visibleIronFace(b, block)) &&
        (!acceptOre || acceptOre(point(block.position), block.name)),
    }).slice(0, 12);
    return [...furnaces, ...ores].map(point);
  }
  fieldWater() {
    const b = this.current();
    const sides = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;
    return findBlocksByName(b, {
      matchesName: (n) => n === "water",
      matchesBlock: ({ position: p }) =>
        this.block(p.offset(0, 1, 0)) === "air" &&
        sides.some(([x, z]) =>
          ["grass_block", "dirt"].includes(this.block(p.offset(x, 0, z)) ?? ""),
        ),
      maxDistance: 48,
      spherical: true,
      count: 16,
    }).map(point);
  }
  seedGrass() {
    return findBlocksByName(this.current(), {
      matchesName: (n) => n === "short_grass" || n === "fern",
      maxDistance: 24,
      spherical: true,
      count: 32,
    }).map(point);
  }
  foodCrops() {
    const b = this.current();
    return findBlocksByName(b, {
      matchesName: (n) => n === "wheat",
      matchesBlock: (block) => b.canSeeBlock(block),
      maxDistance: 64,
      spherical: true,
      count: 24,
    }).map(point);
  }
  ripeBerries() {
    return findBlocksByName(this.current(), {
      matchesName: (n) => n === "sweet_berry_bush",
      matchesBlock: (b) => Number(b.getProperties().age) === 3,
      maxDistance: 24,
      count: 12,
    }).map(point);
  }
  timberRoute(
    trees: Point[],
    home?: Point,
    report?: TimberReport,
    firstCut?: (root: Point) => Point,
    canUseGate?: (at: Point) => boolean,
  ) {
    return timberRoute(
      this.current(),
      trees,
      home,
      report,
      firstCut,
      canUseGate,
    );
  }
  trees(accept?: (p: Point) => boolean) {
    const b = this.current();
    return findBlocksByName(b, {
      matchesName: (name) => name.endsWith("_log"),
      matchesBlock: ({ position: p }) =>
        treeSoil.has(this.block(p.offset(0, -1, 0)) ?? "") &&
        (!accept || accept(point(p))),
      spherical: true,
      maxDistance: timberRadius,
      count: 64,
    }).map(point);
  }
  cropAge(p: Point) {
    const b = this.current().blockAt(new Vec3(p.x, p.y, p.z));
    const age = b?.getProperties().age;
    return age === undefined ? null : Number(age);
  }
  recipe(name: string, stock: Record<string, number>) {
    const registry = this.current().registry;
    const target = registry.itemsByName[name];
    if (!target) return;
    const options = [];
    for (const r of registry.recipes[target.id] ?? []) {
      const parts = "inShape" in r ? r.inShape.flat() : r.ingredients;
      const input: Record<string, number> = {};
      let usable = true;
      for (const i of parts) {
        if (i == null) continue;
        const id = typeof i === "number" ? i : Array.isArray(i) ? i[0] : i.id;
        const ingredient =
          typeof id === "number" ? registry.items[id]?.name : undefined;
        if (!ingredient || ingredient === name) {
          usable = false;
          break;
        }
        input[ingredient] = (input[ingredient] ?? 0) + 1;
      }
      if (!usable || !Object.keys(input).length) continue;
      const missing = Object.entries(input).reduce(
        (n, [k, v]) => n + Math.max(0, v - (stock[k] ?? 0)),
        0,
      );
      const count =
        typeof r.result === "object" && r.result !== null && "count" in r.result
          ? (r.result.count ?? 1)
          : 1;
      const table =
        "inShape" in r
          ? r.inShape.length > 2 || r.inShape.some((row) => row.length > 2)
          : parts.length > 4;
      options.push({ input, count, table, missing });
    }
    return options.sort((a, b) => a.missing - b.missing)[0];
  }
  // These slots are excluded by inventory.items(). Keep worn gear out
  // of stock available to recipes, deposits and supply reservations.
  wornArmor() {
    const b = this.current();
    return ["head", "torso", "legs", "feet"].flatMap((part) => {
      const item = b.inventory.slots[b.getEquipmentDestSlot(part)];
      return item ? [item.name] : [];
    });
  }
  context() {
    const b = this.current();
    const stock: Record<string, number> = {};
    for (const item of b.inventory.items())
      stock[item.name] = (stock[item.name] ?? 0) + item.count;
    return {
      dimension: b.game.dimension,
      position: point(b.entity.position),
      stock,
      tick: b.time.timeOfDay,
      day: b.time.day,
      away: !Object.keys(b.players).some((s) =>
        sameMinecraftIdentity(s, this.owner),
      ),
      health: b.health,
      food: b.food,
      rain: observedRain(b) ?? false,
    };
  }
  live() {
    const b = this.current();
    let items = 0;
    const entities = Object.values(b.entities)
      .filter(
        (e) =>
          e !== b.entity &&
          e.position.distanceTo(b.entity.position) <= 288 &&
          (npcTypes.has(e.type) ||
            npcTypes.has(b.registry.entitiesByName[e.name ?? ""]?.type ?? "") ||
            e.type === "player" ||
            isItem(e)),
      )
      .sort(
        (a, c) =>
          a.position.distanceTo(b.entity.position) -
          c.position.distanceTo(b.entity.position),
      )
      .filter((e) => !isItem(e) || ++items <= 96)
      .map((e) => ({
        ...point(e.position),
        ...appearance(b, e),
        name: e.type === "player" ? "player" : (e.name ?? e.type),
        ...(e.type === "player" || isItem(e) ? {} : { number: e.id }),
        hostile: isHostileEntity(e.name ?? "", e.type, b.registry, e.metadata),
      }));
    const equipment = ["hand", "off-hand", "head", "torso", "legs", "feet"].map(
      (part) => b.inventory.slots[b.getEquipmentDestSlot(part)]?.name ?? null,
    );
    const selected = b.quickBarSlot;
    const slots = b.inventory.slots.slice(0, 46).map((item, index) =>
      index < 5 || !item
        ? null
        : {
            name: item.name,
            count: item.count,
            ...(item.maxDurability
              ? {
                  max: item.maxDurability,
                  left: item.maxDurability - item.durabilityUsed,
                }
              : {}),
          },
    );
    // Share one small default model per visible block item, independent of count.
    const iconNames = new Set([
      ...equipment,
      ...slots.map((i) => i?.name),
      ...entities.map((e) => ("drop" in e ? e.drop : undefined)),
    ]);
    const icons: Record<
      string,
      {
        boxes?: ReturnType<typeof displayBoxes>;
        form?: ReturnType<typeof displayForm>;
      }
    > = {};
    for (const item of iconNames) {
      if (!item) continue;
      const state = b.registry.blocksByName[item]?.defaultState;
      if (state !== undefined)
        icons[item] = {
          boxes: displayBoxes(b.registry, state),
          form: displayForm(b.registry, state),
        };
    }
    return {
      ...this.context(),
      ...this.locations(b),
      experience: b.experience.level,
      experienceProgress: b.experience.progress,
      slots,
      selected,
      ping: b.player.ping,
      eye: b.entity.height ? b.entity.height - 0.18 : 1.62,
      durability: b.inventory
        .items()
        .filter((i) => i.maxDurability)
        .map((i) => ({
          name: i.name,
          slot: i.slot,
          left: i.maxDurability - i.durabilityUsed,
          max: i.maxDurability,
        })),
      yaw: b.entity.yaw,
      pitch: b.entity.pitch,
      oxygen:
        this.oxygen() ??
        (Number.isFinite(b.oxygenLevel) ? b.oxygenLevel : null),
      equipment,
      icons,
      entities,
      path: b.pathfinder.isMoving() ? this.path : [],
      at: Date.now(),
    };
  }
  // Fixed cells share unchanged slabs across frames. Null cells are unknown, never air.
  private sampler(b: Bot, base: number, cache?: Survey["tiles"]) {
    const { minY, height } = b.game as typeof b.game & {
      minY: number;
      height: number;
    };
    const p = new Vec3(0, 0, 0);
    const geometry = new Map<number, ReturnType<typeof displayBoxes>>();
    const width = 16;
    return (x: number, z: number) => {
      p.set(x, base, z);
      const column = b.world.getColumnAt(p) as unknown as
        | {
            getBlockStateId(p: Vec3): number;
            minY?: number;
            sections?: readonly { data?: { value?: number } }[];
          }
        | undefined;
      if (!column) return;
      const key = [x, z].join(",");
      const prev = cache?.get(key);
      if (
        prev?.column === column &&
        prev.slab.y === base &&
        prev.dimension === b.game.dimension
      )
        return prev.slab;
      const palette: (string | null)[] = [null, "air"];
      const ids = new Map<number, number>();
      const models: Record<
        number,
        {
          layer: number;
          form?: ReturnType<typeof displayForm>;
          boxes?: NonNullable<ReturnType<typeof displayBoxes>>;
        }
      > = {};
      const data = new Uint16Array(width ** 2 * slabHeight);
      const index = (stateId: number) => {
        let id = ids.get(stateId);
        if (id === undefined) {
          const n = b.registry.blocksByStateId[stateId]?.name;
          id = !n ? 0 : isAir(n) ? 1 : palette.push(n) - 1;
          if (n && id > 1) {
            if (!geometry.has(stateId))
              geometry.set(stateId, displayBoxes(b.registry, stateId));
            const boxes = geometry.get(stateId);
            models[id] = {
              layer: layerOf(n),
              form: displayForm(b.registry, stateId),
              ...(boxes ? { boxes } : {}),
            };
          }
          ids.set(stateId, id);
        }
        return id;
      };
      for (
        let y = Math.max(minY, base);
        y < Math.min(minY + height, base + slabHeight);
        y++
      ) {
        let offset = (y - base) * width * width;
        // Prismarine's single-valued sections (usually sky) need one
        // palette lookup per plane. Other column implementations fall back.
        const uniform =
          column.minY === minY
            ? column.sections?.[(y - minY) >> 4]?.data?.value
            : undefined;
        if (typeof uniform === "number") {
          data.fill(index(uniform), offset, offset + width * width);
          continue;
        }
        for (let i = 0; i < width; i++)
          for (let j = 0; j < width; j++) {
            p.set(i, y, j);
            data[offset++] = index(column.getBlockStateId(p));
          }
      }
      // Use runs only when smaller than the raw palette indices.
      const runs = new Uint16Array(data.length);
      let used = 0;
      for (let i = 0; i < data.length && used < data.length;) {
        const start = i,
          id = data[i++] ?? 0;
        while (i < data.length && data[i] === id) i++;
        runs[used++] = i - start;
        runs[used++] = id;
      }
      const rle = used < data.length;
      const slab = {
        x,
        y: base,
        z,
        side: width,
        height: slabHeight,
        stride: 1,
        palette,
        models,
        rle,
        data: (rle
          ? Buffer.from(runs.buffer, 0, used * 2)
          : Buffer.from(data.buffer)
        ).toString("base64"),
      };
      if (this.watched === b)
        cache?.set(key, { column, slab, dimension: b.game.dimension });
      return slab;
    };
  }
  volume() {
    const b = this.current(),
      center = b.entity.position;
    const cache = this.tiles;
    const sample = this.sampler(b, Math.floor(center.y / 4) * 4 - 18, cache);
    const parts: Slab[] = [];
    const ox = Math.floor(center.x / 16) * 16,
      oz = Math.floor(center.z / 16) * 16;
    for (const { x, z } of offsets) {
      const slab = sample(ox + x, oz + z);
      if (slab) parts.push(slab);
    }
    for (const [key, { slab }] of cache)
      if (Math.abs(slab.x - ox) > 272 || Math.abs(slab.z - oz) > 272)
        cache.delete(key);
    return parts;
  }
  // One 16x16 slice per pull. Never load chunks, enumerate the whole world,
  // or inspect signs, player identities, chat, NBT or container contents.
  terrain(params: URLSearchParams) {
    if (new Set(params.keys()).size !== params.size) return null;
    const parsed = tile.safeParse(Object.fromEntries(params));
    if (!parsed.success) return null;
    const { x, z, cut, rev } = parsed.data;
    const b = this.current(),
      origin = b.entity.position.floored();
    if (Math.max(Math.abs(x + 8 - origin.x), Math.abs(z + 8 - origin.z)) > 200)
      return null;
    // Mineflayer's game plugin exposes modern dimension bounds at login.
    const { minY, height } = b.game as typeof b.game & {
      minY: number;
      height: number;
    };
    const top = Math.min(minY + height - 1, origin.y + cut);
    if (parsed.data.detail && (x % 16 !== 0 || z % 16 !== 0)) return null;
    const bottom = Math.max(
      minY,
      top - (parsed.data.detail ? slabHeight - 1 : 47),
    );
    // A movable map cut must not evict the recorder's bot-centred slabs.
    const slab = parsed.data.detail
      ? this.sampler(b, top - slabHeight + 1)(x, z)
      : undefined;
    const columns: [number, number, number, string][] = [];
    const features: [number, number, number, string][] = [];
    const overlays: typeof columns = [];
    const modes = parsed.data.layers;
    const mask = new Map<number, string>();
    const openings: [number, number, number, string | null][] = [];
    const p = new Vec3(0, 0, 0);
    for (let i = x; i < x + 16; i++)
      for (let j = z; j < z + 16; j++) {
        p.set(i, top, j);
        // WorldSync returns undefined outside loaded chunks.
        const column = b.world.getColumnAt(p) as unknown as
          { getBlockType(p: Vec3): number } | undefined;
        if (!column) continue;
        p.x = i & 15;
        p.z = j & 15;
        let overlay = false;
        for (let y = top; y >= bottom; y--) {
          p.y = y;
          const id = column.getBlockType(p);
          if (!id) continue;
          const name = b.registry.blocks[id]?.name;
          if (!name || isAir(name)) continue;
          if (modes) {
            if (!mask.has(id)) mask.set(id, modes[layerOf(name)] ?? "0");
            const mode = mask.get(id);
            if (mode === "2") continue;
            if (mode === "1") {
              if (!overlay) overlays.push([i, y, j, name]);
              overlay = true;
              continue;
            }
          }
          columns.push([i, y, j, name]);
          if (facility.test(name) || danger.test(name))
            features.push([i, y, j, name]);
          // A single suspended surface (e.g. a bridge) must not look like a
          // solid wall. Stop at the first floor, or mark the depth unknown.
          if (y > bottom) {
            p.y = y - 1;
            const below = b.registry.blocks[column.getBlockType(p)]?.name;
            if (below && isAir(below)) {
              let floor: string | null = null;
              for (; p.y >= Math.max(bottom, y - 12); p.y--) {
                const n = b.registry.blocks[column.getBlockType(p)]?.name;
                if (n && !isAir(n) && (!modes || modes[layerOf(n)] === "0")) {
                  floor = n;
                  break;
                }
              }
              openings.push([i, p.y, j, floor]);
            }
          }
          break;
        }
      }
    const terrain = {
      x,
      z,
      dimension: b.game.dimension,
      top,
      ...(slab ? { slab } : {}),
      columns,
      features,
      openings,
      overlays,
    };
    const hash = createHash("sha256")
      .update(JSON.stringify(terrain))
      .digest("base64url")
      .slice(0, 16);
    return hash === rev ? { rev: hash } : { ...terrain, rev: hash };
  }
}
