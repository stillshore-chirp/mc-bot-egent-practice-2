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
    rev: z.string().max(24).optional(),
  })
  .strict();
export const isAir = (name: string) =>
  ["air", "cave_air", "void_air"].includes(name);
const facility =
  /chest$|barrel$|furnace$|crafting_table$|_bed$|_door$|lever$|_button$|shulker_box$/u;
const danger =
  /lava|fire$|magma_block|powder_snow|cactus|wither_rose|berry_bush/u;
export class Survey {
  private path: Point[] = [];
  constructor(
    private readonly current: () => Bot,
    private readonly owner: string,
  ) {}
  route(path: readonly Point[]) {
    this.path = path.slice(0, 96).map(point);
  }
  block(p: Point) {
    return this.current().blockAt(new Vec3(p.x, p.y, p.z), false)?.name ?? null;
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
      rain: b.isRaining,
    };
  }
  live() {
    const b = this.current();
    const entities = Object.values(b.entities)
      .filter(
        (e) =>
          e !== b.entity &&
          e.position.distanceTo(b.entity.position) <= 96 &&
          ["player", "mob", "animal", "hostile", "item"].includes(e.type),
      )
      .sort(
        (a, c) =>
          a.position.distanceTo(b.entity.position) -
          c.position.distanceTo(b.entity.position),
      )
      .slice(0, 96)
      .map((e) => ({
        ...point(e.position),
        name: e.type === "player" ? "player" : (e.name ?? e.type),
        hostile: isHostileEntity(e.name ?? "", e.type, b.registry),
      }));
    return {
      ...this.context(),
      yaw: b.entity.yaw,
      pitch: b.entity.pitch,
      oxygen: b.oxygenLevel,
      equipment: ["hand", "off-hand", "head", "torso", "legs", "feet"].map(
        (part) => b.inventory.slots[b.getEquipmentDestSlot(part)]?.name ?? null,
      ),
      entities,
      path: b.pathfinder.isMoving() ? this.path : [],
      at: Date.now(),
    };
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
    if (Math.max(Math.abs(x + 8 - origin.x), Math.abs(z + 8 - origin.z)) > 80)
      return null;
    // Mineflayer's game plugin exposes modern dimension bounds at login.
    const { minY, height } = b.game as typeof b.game & {
      minY: number;
      height: number;
    };
    const top = Math.min(minY + height - 1, origin.y + cut);
    const bottom = Math.max(minY, top - 47);
    const columns: [number, number, number, string][] = [];
    const features: [number, number, number, string][] = [];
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
        for (let y = top; y >= bottom; y--) {
          p.y = y;
          const id = column.getBlockType(p);
          if (!id) continue;
          const name = b.registry.blocks[id]?.name;
          if (!name || isAir(name)) continue;
          columns.push([i, y, j, name]);
          if (facility.test(name) || danger.test(name))
            features.push([i, y, j, name]);
          break;
        }
      }
    const terrain = {
      x,
      z,
      dimension: b.game.dimension,
      top,
      columns,
      features,
    };
    const hash = createHash("sha256")
      .update(JSON.stringify(terrain))
      .digest("base64url")
      .slice(0, 16);
    return hash === rev ? { rev: hash } : { ...terrain, rev: hash };
  }
}
