import { consumeHeld } from "./food.js";
import {
  kit,
  protectiveGear,
  provisions,
  swords,
  type Resource,
  type Slot,
} from "./expedition-kit.js";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { position } from "../control/model.js";
import type { ExpeditionFactory } from "../app/application.js";
import { raycastHitPosition } from "./player-body-observation.js";
import {
  natural,
  air,
  visibleFace,
  dirs,
  heading,
  crafted,
} from "./mine-route.js";
import { activateBlockCancellable } from "./player-body.js";
import { IndoorDoors, indoors } from "./indoor-doors.js";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import type { Expedition } from "../player/runtime.js";
import type { Point } from "./survey.js";
const { goals } = pathfinder;
export const point = (v: Point) => new Vec3(v.x, v.y, v.z);

const digging = (target: unknown) => target != null;
const pick = "diamond_pickaxe";
const layout = z.strictObject({
  home: position,
  table: position,
  chest: position,
  entry: position,
  field: position.optional(),
  grove: position.optional(),
  outward: z.int().min(0).max(3),
});
type Base = z.infer<typeof layout>;
export function loadExpedition(): ExpeditionFactory {
  const base = layout.parse(
    JSON.parse(readFileSync("data/diamond-expedition.json", "utf8")) as unknown,
  );
  return (bot, allowed) => new DiamondExpedition(bot, allowed, base);
}
export class DiamondExpedition implements Expedition {
  private doors = new IndoorDoors();
  signal!: AbortSignal;
  report!: (label: string) => void;
  get home() {
    return point(this.base.home);
  }
  get table() {
    return point(this.base.table);
  }
  stage = "start";
  phase = "準備";
  startedAt = new Date().toISOString();
  lost = false;
  active = false;
  made = false;
  arrived = false;
  operation: string | null = null;
  composting = false;
  converting = false;
  progress() {
    return {
      phase: this.phase,
      active: this.active,
      health: Math.ceil(this.bot.health * 2) / 2,
      food: this.bot.food,
      wheat: this.count("wheat"),
      bread: this.count("bread"),
      greens: this.leaves(),
      meal: this.count("bone_meal"),
      composting: this.composting,
      converting: this.converting,
      planks: this.bot.inventory
        .items()
        .reduce((n, i) => n + (i.name.endsWith("_planks") ? i.count : 0), 0),
      operation: this.active
        ? digging(this.bot.targetDigBlock)
          ? "dig"
          : this.bot.pathfinder.isMoving()
            ? "move_to"
            : this.operation
        : null,
      startedAt: this.startedAt,
      iron: this.recovered("raw_iron"),
      diamond: this.recovered("diamond"),
      sticks: this.count("stick"),
      stone: this.count("stone_pickaxe"),
      ingots: this.count("iron_ingot"),
      tool: this.count("iron_pickaxe") > 0,
      crafted: this.made,
      home: this.arrived,
    };
  }
  begin(phase: string) {
    this.phase = phase;
    this.startedAt = new Date().toISOString();
  }
  constructor(
    readonly bot: Bot,
    readonly allowed: (p: Point) => boolean,
    readonly base: Base,
  ) {}
  get pos() {
    return this.bot.entity.position.floored();
  }
  count(name: string) {
    return this.bot.inventory
      .items()
      .reduce((n, i) => n + (i.name === name ? i.count : 0), 0);
  }
  check(p = this.pos) {
    this.signal.throwIfAborted();
    if (
      !this.allowed(p) ||
      this.lost ||
      this.bot.health <= 0 ||
      this.bot.game.dimension !== "overworld"
    )
      throw Error("policy");
  }
  async wait(ms = 200) {
    await delay(ms, undefined, { signal: this.signal });
    this.check();
  }
  name(p: Vec3) {
    return this.bot.blockAt(p, false)?.name ?? "unknown";
  }
  block(p: Vec3) {
    this.check(p);
    const b = this.bot.blockAt(p);
    if (!b) throw Error("unloaded");
    return b;
  }

  async walk(p: Vec3, range = 0) {
    for (let i = 0; ; i++) {
      try {
        return await this.attempt(p, range);
      } catch (error) {
        this.check();
        if (i >= 2) throw error;
        await this.wait(350);
      }
    }
  }
  async attempt(p: Vec3, range = 0) {
    this.check(p);
    if (this.pos.distanceTo(p) <= range) return;
    const b = this.bot;
    const timer = setTimeout(() => b.pathfinder.setGoal(null), 16000);
    try {
      await this.doors.travel(
        b,
        range
          ? new goals.GoalNear(p.x, p.y, p.z, range)
          : new goals.GoalBlock(p.x, p.y, p.z),
        this.signal,
        (at) => this.allowed(at),
        (block, valid) =>
          activateBlockCancellable(b, block, this.signal, undefined, 1, valid),
        () => !this.lost && this.allowed(p),
      );
      await this.wait(220);
      if (this.pos.distanceTo(p) > range + 0.01) throw Error("short_walk");
    } finally {
      clearTimeout(timer);
    }
  }
  async equip(name: string) {
    this.check();
    const i = this.bot.inventory.items().find((x) => x.name === name);
    if (!i) throw Error("missing_tool");
    if (this.bot.heldItem?.slot !== i.slot) await this.bot.equip(i, "hand");
    this.check();
    if (this.bot.heldItem?.name !== name) throw Error("not_equipped");
  }
  async craft(name: string) {
    this.check(this.table);
    const id = this.bot.registry.itemsByName[name]?.id;
    const table = this.block(this.table);
    if (
      id === undefined ||
      table.name !== "crafting_table" ||
      this.pos.distanceTo(this.table) > 4
    )
      throw Error("table");
    const recipe = this.bot.recipesFor(id, null, 1, table)[0];
    if (!recipe) throw Error("recipe");
    const before = this.count(name);
    this.operation = "craft";
    try {
      await this.bot.craft(recipe, 1, table);
    } finally {
      this.operation = null;
    }
    await this.wait(350);
    for (let n = 0; n < 6 && this.count(name) <= before; n++)
      await this.wait(200);
    if (this.count(name) <= before) throw Error("craft_delta");
  }
  indoor(p: Vec3) {
    return indoors(this.bot, p);
  }
  ray(o: Vec3, d: Vec3, r: number) {
    const hit = raycastHitPosition(this.bot.world.raycast(o, d, r));
    return hit ? this.bot.blockAt(hit, false) : null;
  }
  see(p: Vec3) {
    const eye = this.bot.entity.position.offset(0, 1.62, 0);
    return visibleFace(eye, p, (o, d, r) => this.ray(o, d, r));
  }
  async jump(q: Vec3) {
    const b = this.bot;
    this.check(q);
    if (q.y !== this.pos.y + 1 || q.distanceTo(this.pos) > 1.45) return;
    await b.lookAt(q.offset(0.5, 1.5, 0.5), true);
    this.check(q);
    b.setControlState("jump", true);
    b.setControlState("forward", true);
    try {
      for (let j = 0; j < 17; j++) {
        await this.wait(50);
        if (this.pos.equals(q)) break;
      }
    } finally {
      b.clearControlStates();
    }
    await this.wait(350);
  }
  async rise() {
    await this.walk(point(this.base.entry), 2).catch(() => this.check());
    for (let n = 0; n < 24 && this.pos.y < this.home.y - 1; n++) {
      const p = this.pos;
      const steps = dirs
        .map((d) => p.plus(d).offset(0, 1, 0))
        .filter(
          (q) =>
            this.allowed(q) &&
            air.test(this.name(q)) &&
            air.test(this.name(q.offset(0, 1, 0))) &&
            natural.test(this.name(q.offset(0, -1, 0))),
        );
      let moved = false;
      for (const q of steps) {
        try {
          await this.attempt(q);
        } catch {
          await this.jump(q);
        }
        if (this.pos.equals(q)) {
          moved = true;
          break;
        }
      }
      if (!moved) {
        const floor = p.offset(0, -1, 0);
        if (
          !this.count("dirt") ||
          !air.test(this.name(p)) ||
          !air.test(this.name(p.offset(0, 2, 0))) ||
          !natural.test(this.name(floor))
        )
          break;
        await this.equip("dirt");
        await this.bot.lookAt(p.offset(0.5, 0, 0.5), true);
        this.check(p);
        this.bot.setControlState("jump", true);
        try {
          for (
            let j = 0;
            j < 14 && this.bot.entity.position.y - p.y < 1.05;
            j++
          )
            await this.wait(45);
          if (this.bot.entity.position.y - p.y >= 1.05)
            await this.bot.placeBlock(this.block(floor), new Vec3(0, 1, 0));
        } finally {
          this.bot.clearControlStates();
        }
        await this.wait(450);
        if (this.pos.y <= p.y) break;
      }
    }
  }
  unsafeOutside() {
    const t = this.bot.time.timeOfDay;
    return t >= 11400 || this.bot.health < 12 || this.bot.food < 9;
  }
  async rest() {
    const b = this.bot;
    if (b.time.timeOfDay < 11400) return;
    this.report((this.stage = "屋内で夜明けを待つ"));
    const bed = dirs
      .flatMap((d) => [this.pos.plus(d), this.pos.plus(d.scaled(2))])
      .find((q) => this.allowed(q) && this.name(q).endsWith("_bed"));
    while (b.time.timeOfDay >= 11400) {
      this.check();
      if (
        bed &&
        b.time.timeOfDay >= 12542 &&
        b.time.timeOfDay < 23000 &&
        !b.isSleeping
      ) {
        await b.sleep(this.block(bed)).catch(() => this.check());
      }
      if (b.isSleeping) this.operation = "sleep";
      await this.wait(2000);
      while (b.isSleeping) await this.wait(500);
      this.operation = null;
    }
  }
  leaves() {
    return this.bot.inventory
      .items()
      .reduce((n, i) => n + (this.compostable(i.name) ? i.count : 0), 0);
  }
  compostable(name: string) {
    return (
      name.endsWith("_leaves") ||
      name === "short_grass" ||
      name === "fern" ||
      name === "wildflowers"
    );
  }
  async mowField() {
    if (!this.base.field || !this.count("shears")) return;
    const b = this.bot;
    const center = point(this.base.field).offset(0, 1, 0);
    const safe = () =>
      b.health >= 4 && b.time.timeOfDay < 9800 && !this.danger();
    if (!safe()) return;
    this.report((this.stage = "畑の周りの草を刈って骨粉を準備"));
    await this.walk(center, 1);
    const seen = new Set<string>();
    for (let i = 0; i < 90 && safe() && this.leaves() < 68; i++) {
      const eye = b.entity.position.offset(0, 1.62, 0);
      let best: Vec3 | undefined;
      for (let j = 0; j < 64; j++) {
        const a = (j * Math.PI) / 32;
        for (const slope of [-0.12, -0.24, -0.45, -0.8, -1.6]) {
          const q = raycastHitPosition(
            b.world.raycast(
              eye,
              new Vec3(Math.sin(a), slope, Math.cos(a)).normalize(),
              14,
              (x) =>
                x.shapes.length > 0 ||
                /^(?:tall_grass|short_grass|fern)$/u.test(x.name),
            ),
          );
          if (!q || !/^(?:tall_grass|short_grass|fern)$/u.test(this.name(q)))
            continue;
          if (
            !this.allowed(q) ||
            seen.has(q.toString()) ||
            q.distanceTo(center) > 14 ||
            Math.abs(center.y - q.y) > 2 ||
            this.name(q.offset(0, -1, 0)) !== "grass_block"
          )
            continue;
          if (!best || q.distanceTo(eye) < best.distanceTo(eye)) best = q;
        }
      }
      if (!best) break;
      seen.add(best.toString());
      if (best.distanceTo(eye) > 3.5)
        await this.attempt(best, 1).catch(() => this.check());
      if (!safe()) break;
      const target = this.block(best);
      if (
        !/^(?:tall_grass|short_grass|fern)$/u.test(target.name) ||
        !b.canDigBlock(target) ||
        !b.canSeeBlock(target)
      )
        continue;
      await this.equip("shears");
      await b.dig(target, true);
      await this.wait(150);
      if (this.pos.distanceTo(best) > 1)
        await this.attempt(best).catch(() => this.check());
      await this.wait(220);
    }
    await this.wait(800);
  }
  async gatherLeaves() {
    const grove = this.base.grove;
    if (!grove) return;
    const b = this.bot;
    const initial = b.health;
    const safe = () =>
      b.health >= Math.max(4, initial) &&
      b.food >= 11 &&
      b.time.timeOfDay < 10300 &&
      !this.danger();
    const target = 110;
    const occluded = new Set<string>();
    const visited = new Set<string>();
    for (let step = 0; step < 18 && safe() && this.leaves() < target; step++) {
      if (!step) {
        this.report((this.stage = "前に木材を採取した場所で葉を探す"));
        await this.walk(point(grove), 3);
      }
      if (!safe()) break;
      const eye = b.entity.position.offset(0, 1.62, 0);
      const crowns: Vec3[] = [];
      for (let k = 0; k < 96; k++) {
        const a = (k * Math.PI) / 48;
        for (const y of [0.1, 0.25, 0.5, 0.8, 1.5]) {
          const v = this.ray(
            eye,
            new Vec3(Math.sin(a), y, Math.cos(a)).normalize(),
            32,
          );
          if (
            v?.name.endsWith("_leaves") &&
            v.getProperties().persistent === false &&
            this.allowed(v.position) &&
            v.position.distanceTo(this.home) > 20 &&
            v.position.distanceTo(point(grove)) < 15 &&
            !visited.has(v.position.toString())
          )
            crowns.push(v.position);
        }
      }
      const next = crowns.sort(
        (a, c) => a.distanceTo(eye) - c.distanceTo(eye),
      )[0];
      if (!next) {
        const q = point(grove).plus(
          heading(0, this.base.outward + step).scaled(
            6 + Math.floor(step / 4) * 3,
          ),
        );
        if (this.allowed(q)) await this.attempt(q, 4).catch(() => this.check());
        continue;
      }
      visited.add(next.toString());
      const ground = new Vec3(next.x, point(grove).y, next.z);
      if (this.allowed(ground) && next.distanceTo(eye) > 3.8)
        await this.attempt(ground, 2).catch(() => this.check());
      this.report((this.stage = "自然の葉を採取"));
      if (!safe()) break;
      await this.equip("shears");
      const origin = this.pos;
      // Take only non-persistent leaves, without placing or climbing on the tree.
      for (let n = 0; n < 25 && safe() && this.leaves() < target; n++) {
        let found = false;
        for (let i = 0; i < 80; i++) {
          const a = (i * Math.PI) / 10;
          const hit = this.ray(
            b.entity.position.offset(0, 1.62, 0),
            new Vec3(
              Math.sin(a),
              0.15 + Math.floor(i / 20) * 0.8,
              Math.cos(a),
            ).normalize(),
            4,
          );
          if (
            !hit?.name.endsWith("_leaves") ||
            hit.getProperties().persistent !== false ||
            !this.allowed(hit.position) ||
            occluded.has(hit.position.toString()) ||
            !b.canDigBlock(hit) ||
            hit.position.distanceTo(this.home) < 20
          )
            continue;
          this.check(hit.position);
          if (b.heldItem?.name !== "shears") break;
          try {
            await b.dig(hit, true, "raycast");
          } catch (error) {
            this.check();
            if (
              !(error instanceof Error) ||
              error.message !== "Block not in view"
            )
              throw error;
            // An edge ray may hit a leaf even when no face centre is in view.
            occluded.add(hit.position.toString());
            continue;
          }
          await this.wait(120);
          found = true;
          break;
        }
        if (!found) break;
      }
      await this.wait(900);
      const drops = Object.values(b.entities)
        .filter((e) => e.name === "item" && e.position.distanceTo(origin) < 6)
        .sort(
          (a, c) =>
            a.position.distanceTo(origin) - c.position.distanceTo(origin),
        );
      for (const e of drops) {
        if (
          !safe() ||
          !b.entities[e.id] ||
          e.name !== "item" ||
          !e.getDroppedItem()?.name.endsWith("_leaves") ||
          e.position.distanceTo(origin) > 6
        )
          continue;
        const landing = e.position.floored();
        if (Math.abs(landing.y - origin.y) > 2) continue;
        await this.attempt(landing).catch(() => this.check());
      }
      if (!this.count("shears")) break;
    }
  }
  async compost() {
    this.composting = true;
    try {
      await this.makeMeal();
    } finally {
      this.composting = false;
      this.converting = false;
    }
  }
  async makeMeal() {
    const b = this.bot;
    this.begin("補給");
    if (!this.count("shears") && !this.leaves()) {
      this.report((this.stage = "余剰の鉄でハサミを準備"));
      await this.smelt(2);
    }
    this.report((this.stage = "作業台のそばのコンポスターを確認"));
    await this.walk(this.table, 2);
    const beside = dirs.map((d) => this.table.plus(d));
    let site = beside.find(
      (p) => this.allowed(p) && this.name(p) === "composter",
    );
    if (!site) {
      if (!this.count("composter")) {
        if (
          !b.inventory
            .items()
            .some((i) => i.name.endsWith("_planks") && i.count >= 6)
        )
          await this.timber(true, true);
        await this.walk(this.table, 2);
        const wood = b.inventory
          .items()
          .find((i) => i.name.endsWith("_planks") && i.count >= 6);
        if (!wood) return;
        for (let i = 0; i < 2; i++)
          await this.craft(wood.name.replace(/_planks$/u, "_slab"));
        await this.craft("composter");
      }
      site = beside.find(
        (p) =>
          this.allowed(p) &&
          this.name(p) === "air" &&
          this.name(p.offset(0, 1, 0)) === "air" &&
          !this.pos.equals(p) &&
          this.block(p.offset(0, -1, 0)).boundingBox === "block" &&
          !dirs.some((d) => this.name(p.plus(d)).endsWith("_door")),
      );
      if (!site) return;
      await this.equip("composter");
      await b.placeBlock(this.block(site.offset(0, -1, 0)), new Vec3(0, 1, 0));
      await this.wait(350);
    }
    if (this.name(site) !== "composter") return;
    if (this.leaves() < 20) await this.mowField();
    if (this.count("shears") && this.leaves() < 18 && b.time.timeOfDay < 7800) {
      try {
        await this.gatherLeaves();
      } catch (error) {
        this.check();
        if (!this.leaves()) throw error;
      }
    }
    this.converting = true;
    this.report((this.stage = "草や葉を堆肥化して骨粉を作る"));
    await this.walk(site, 1);
    for (let i = 0; i < 210 && this.count("bone_meal") < 7; i++) {
      const composter = this.block(site);
      if (composter.name !== "composter") break;
      const level = Number(composter.getProperties().level);
      if (level === 7) {
        await this.wait(1100);
        continue;
      }
      if (level === 8) {
        await b.activateBlock(composter);
        await this.wait(1100);
        const position = site;
        const meal = Object.values(b.entities).find(
          (e) =>
            e.name === "item" &&
            e.position.distanceTo(position) < 3 &&
            e.getDroppedItem()?.name === "bone_meal",
        );
        if (meal)
          await this.attempt(meal.position.floored()).catch(() => this.check());
        await this.wait(300);
        continue;
      }
      const leaf = b.inventory.items().find((i) => this.compostable(i.name));
      if (!leaf || !Number.isInteger(level)) break;
      await this.equip(leaf.name);
      const old = this.leaves();
      await b.activateBlock(composter);
      await this.wait(170);
      if (old === this.leaves()) await this.wait(450);
      if (
        old === this.leaves() &&
        Number(this.block(site).getProperties().level) < 7
      )
        break;
    }
  }
  async fertilize(plant: Vec3) {
    const b = this.bot;
    // Harvest only a crop that can be seen from the current eye position.
    const crop = () => {
      const o = b.entity.position.offset(0, 1.62, 0);
      const d = plant.offset(0.5, 0.5, 0.5).minus(o);
      if (d.norm() > 4.5 || !this.allowed(plant)) return;
      const hit = raycastHitPosition(
        b.world.raycast(
          o,
          d.normalize(),
          4.5,
          (x) => x.name === "wheat" || x.shapes.length > 0,
        ),
      );
      if (!hit?.equals(plant)) return;
      const cell = this.block(plant);
      if (cell.name === "wheat") return cell;
    };
    let wheat = crop();
    if (!wheat) return;
    for (let n = 0; n < 6 && wheat; n++) {
      const age = Number(wheat.getProperties().age);
      this.report((this.stage = "小麦の生育を確認・" + String(age) + "/7"));
      if (age >= 7 || !this.count("bone_meal")) break;
      await this.equip("bone_meal");
      await b.activateBlock(wheat);
      await this.wait(350);
      wheat = crop();
      if (wheat && Number(wheat.getProperties().age) <= age) break;
    }
  }
  async sowBeside(field: Vec3) {
    const b = this.bot;
    if (
      !this.count("wooden_hoe") ||
      !this.count("wheat_seeds") ||
      this.name(field) !== "wheat" ||
      this.name(field.offset(0, -1, 0)) !== "farmland"
    )
      return;
    for (const d of dirs) {
      if (!this.count("wheat_seeds") || this.danger()) return;
      const q = field.plus(d),
        soil = q.offset(0, -1, 0);
      if (
        !this.allowed(q) ||
        !this.allowed(soil) ||
        this.name(q) !== "air" ||
        q.equals(this.pos) ||
        this.pos.distanceTo(q) > 3 ||
        !b.canSeeBlock(this.block(soil))
      )
        continue;
      if (
        ["dirt", "grass_block"].includes(this.name(soil)) &&
        Number(this.block(field.offset(0, -1, 0)).getProperties().moisture) > 0
      ) {
        await this.equip("wooden_hoe");
        this.check(soil);
        await b.activateBlock(this.block(soil));
        await this.wait(300);
      }
      if (this.name(soil) !== "farmland" || this.name(q) !== "air") continue;
      await this.equip("wheat_seeds");
      await b
        .placeBlock(this.block(soil), new Vec3(0, 1, 0))
        .catch(() => this.check());
      await this.wait(200);
      if (this.name(q) === "wheat")
        this.report((this.stage = "隣の畝にも小麦を植え付け"));
    }
  }
  async harvest(local = false) {
    const b = this.bot;
    const seed = new Map([
      ["wheat", "wheat_seeds"],
      ["carrots", "carrot"],
      ["potatoes", "potato"],
    ]);
    const visible = (d: Vec3, r: number) => {
      const eye = b.entity.position.offset(0, 1.62, 0);
      const face = raycastHitPosition(
        b.world.raycast(
          eye,
          d.normalize(),
          r,
          (x) =>
            seed.has(x.name) ||
            x.boundingBox === "block" ||
            x.shapes.length > 0,
        ),
      );
      if (!face || !this.allowed(face)) return;
      const crop = this.block(face);
      if (seed.has(crop.name) && Number(crop.getProperties().age) === 7)
        return face;
    };
    const unsafe = () =>
      b.time.timeOfDay >= 10800 ||
      b.health < (local ? 4 : 6) ||
      Object.values(b.entities).some(
        (e) =>
          e.type === "hostile" && e.position.distanceTo(b.entity.position) < 12,
      );
    const entry = point(this.base.entry);
    const field = this.base.field
      ? point(this.base.field).offset(0, 1, 0)
      : null;
    const route = [
      ...(field ? [field] : []),
      entry,
      ...Array.from({ length: 6 }, (_, i) =>
        entry.plus(heading(0, this.base.outward + i).scaled(i < 4 ? 26 : 40)),
      ),
    ];
    for (const q of local && field ? [field] : route) {
      if (unsafe()) break;
      if (this.allowed(q))
        await this.attempt(q, field === q ? 1 : 4).catch(() => this.check());
      if (unsafe()) break;
      if (field && field === q) {
        for (const drop of Object.values(b.entities)) {
          if (
            unsafe() ||
            drop.name !== "item" ||
            !["bone", "bone_meal", "apple", "wheat"].includes(
              drop.getDroppedItem()?.name ?? "",
            )
          )
            continue;
          const pos = drop.position.floored();
          if (
            !this.allowed(pos) ||
            pos.distanceTo(this.pos) > 16 ||
            !b.canSeeBlock(this.block(pos.offset(0, -1, 0)))
          )
            continue;
          this.report((this.stage = "見えている補給物資を回収"));
          await this.attempt(pos, 1).catch(() => this.check());
          await this.wait(650);
          if (this.count("apple") || this.count("wheat") >= 3) return;
          if (this.count("bone")) return;
          await this.attempt(field, 1).catch(() => this.check());
        }
        if (local && this.pos.distanceTo(field) <= 2)
          await this.sowBeside(field);
        const rows = [field, ...dirs.map((d) => field.plus(d))]
          .flatMap((q) => {
            if (!this.allowed(q) || q.distanceTo(this.pos) > 3) return [];
            const cell = this.block(q);
            if (cell.name !== "wheat" || !b.canSeeBlock(cell)) return [];
            return [{ q, age: Number(cell.getProperties().age) }];
          })
          .sort((a, c) => c.age - a.age);
        let remaining = 3 - this.count("wheat");
        for (const { q } of rows) {
          if (unsafe() || remaining <= 0) break;
          await this.fertilize(q);
          if (
            this.name(q) === "wheat" &&
            Number(this.block(q).getProperties().age) === 7
          )
            remaining--;
        }
      }
      const eye = b.entity.position.offset(0, 1.62, 0);
      const stocks = new Map<string, Vec3>();
      for (let k = 0; k < 128; k++)
        for (const slope of [-0.4, -0.2, -0.12, -0.04, 0, 0.08, 0.15, 0.3]) {
          const a = (k * Math.PI) / 64;
          const h = this.ray(
            eye,
            new Vec3(Math.sin(a), slope, Math.cos(a)).normalize(),
            32,
          );
          if (
            h &&
            ["barrel", "chest"].includes(h.name) &&
            this.allowed(h.position) &&
            h.position.distanceTo(this.table) < 40
          )
            stocks.set(h.position.toString(), h.position);
        }
      for (const pos of stocks.values()) {
        if (unsafe() || pos.equals(point(this.base.chest))) continue;
        await this.attempt(pos, 2).catch(() => this.check());
        if (!this.see(pos)) continue;
        const chest = await b.openContainer(this.block(pos));
        try {
          await this.wait(250);
          const supply = chest
            .containerItems()
            .find((i) =>
              [
                "bread",
                "cooked_beef",
                "baked_potato",
                "carrot",
                "apple",
                "cooked_porkchop",
              ].includes(i.name),
            );
          if (supply) {
            this.check(pos);
            await chest.withdraw(supply.type, null, Math.min(supply.count, 4));
            return;
          }
        } finally {
          await chest.close();
        }
      }
      const candidates = new Map<string, Vec3>();
      if (
        field &&
        visible(field.offset(0.5, 0.5, 0.5).minus(eye), 4)?.equals(field)
      )
        candidates.set(field.toString(), field);
      for (let k = 0; k < 128; k++)
        for (const slope of [
          -0.04, -0.09, -0.16, -0.3, -0.5, -0.75, -1, -1.4,
        ]) {
          const a = (k * Math.PI) / 64;
          const p = visible(new Vec3(Math.sin(a), slope, Math.cos(a)), 26);
          if (p) candidates.set(p.toString(), p);
        }
      this.report(
        (this.stage = "成熟作物を視認・" + String(candidates.size) + "株"),
      );
      for (const p of [...candidates.values()].sort(
        (a, c) => a.distanceTo(this.pos) - c.distanceTo(this.pos),
      )) {
        if (unsafe()) break;
        await this.attempt(p, 1).catch(() => this.check());
        if (
          this.pos.distanceTo(p) > 1.5 ||
          !visible(
            p.offset(0.5, 0.5, 0.5).minus(b.entity.position.offset(0, 1.62, 0)),
            3,
          )?.equals(p)
        )
          continue;
        const crop = this.block(p),
          plant = seed.get(crop.name),
          soil = p.offset(0, -1, 0);
        if (!plant || this.block(soil).name !== "farmland") continue;
        const produce = plant === "wheat_seeds" ? "wheat" : plant;
        const previous = this.count(produce);
        await b.dig(crop, true);
        await this.wait(650);
        if (!this.count(plant) || this.count(produce) <= previous) {
          await this.attempt(p).catch(() => this.check());
          await this.wait(450);
          if (this.count(produce) <= previous && !unsafe()) {
            const drop = Object.values(b.entities).find(
              (e) =>
                e.name === "item" &&
                e.position.distanceTo(p) < 3 &&
                e.getDroppedItem()?.name === produce,
            );
            if (drop) {
              await this.attempt(drop.position.floored()).catch(() =>
                this.check(),
              );
              await this.wait(500);
            }
          }
        }
        if (this.count(plant) && this.name(p) === "air") {
          await this.equip(plant);
          await b.placeBlock(this.block(soil), new Vec3(0, 1, 0));
          await this.wait();
        }
        if (
          this.count("wheat") >= 3 ||
          this.count("carrot") >= 2 ||
          this.count("potato") >= 3
        )
          return;
      }
    }
  }
  // Work in a lit enclosed stair only. In the open, retreat before dusk.
  danger() {
    const b = this.bot;
    return Object.values(b.entities).some(
      (e) =>
        e.type === "hostile" &&
        e.position.distanceTo(b.entity.position) < 12 &&
        !b.world.raycast(
          b.entity.position.offset(0, 1.62, 0),
          e.position
            .offset(0, e.height / 2, 0)
            .minus(b.entity.position.offset(0, 1.62, 0))
            .normalize(),
          e.position.distanceTo(b.entity.position),
        ),
    );
  }
  sticksNeeded() {
    return 4 + 2 * Math.max(0, 3 - this.count("stone_pickaxe"));
  }
  shelteredWork() {
    const b = this.bot;
    return (
      b.health >= 7 &&
      b.food >= 14 &&
      !!this.count("torch") &&
      this.count("stick") >= this.sticksNeeded() &&
      b.time.timeOfDay < 9500 &&
      !this.danger()
    );
  }
  canResumeDescent() {
    // A return trip on a verified, lit staircase can advance while crops grow.
    // Require new iron, a rested player and a large daylight margin.
    return (
      this.recovered("raw_iron") >= 3 &&
      this.count("iron_pickaxe") > 0 &&
      this.count("stone_pickaxe") >= 1 &&
      this.count("stick") >= 2 &&
      this.knownSteps.some((p) => p.y <= 16) &&
      this.count("torch") >= 12 &&
      this.bot.health >= 9 &&
      this.bot.food >= 14 &&
      this.bot.time.timeOfDay < 6000 &&
      !this.danger()
    );
  }
  worn(slot: Slot) {
    return this.bot.inventory.slots[this.bot.getEquipmentDestSlot(slot)]?.name;
  }
  carried() {
    const stock = new Map<string, number>();
    for (const i of this.bot.inventory.items())
      stock.set(i.name, (stock.get(i.name) ?? 0) + i.count);
    return kit(
      (name) => stock.get(name) ?? 0,
      (slot) => this.worn(slot),
    );
  }
  async dress() {
    for (const { slot, names } of protectiveGear) {
      this.check();
      const current = this.worn(slot);
      if (
        current &&
        (names.some((n) => n === current) ||
          slot === "off-hand" ||
          current === "elytra")
      )
        continue;
      for (const name of names) {
        const item = this.bot.inventory.items().find((i) => i.name === name);
        if (!item) continue;
        await this.bot.equip(item, slot);
        await this.wait();
        if (this.worn(slot) !== name) throw Error("gear");
        break;
      }
    }
  }
  async provisions(shortTrip = false, reserve = 0) {
    for (let pass = 0; pass < 3; pass++) {
      const { health, food } = this.bot;
      const meals = this.carried().meals;
      await this.restock(shortTrip, reserve);
      if (reserve) {
        if (
          this.carried().meals >= reserve &&
          this.bot.health >= 14 &&
          this.bot.food >= 14
        )
          return;
      } else if (
        (this.bot.health >= 12 && this.bot.food >= 9) ||
        (shortTrip && this.shelteredWork()) ||
        (!shortTrip && this.canResumeDescent())
      )
        return;
      if (
        this.bot.health <= health &&
        this.bot.food <= food &&
        this.carried().meals <= meals
      )
        break;
    }
    throw Error("restock_food");
  }
  async restock(shortTrip: boolean, reserve = 0) {
    const b = this.bot;
    const foods = provisions;
    const available = () => foods.find((n) => this.count(n));
    const enoughWood = () =>
      this.count("stick") >= this.sticksNeeded() ||
      b.inventory.items().some((i) => i.name.endsWith("_log") && i.count >= 2);
    const needFood = () =>
      this.carried().meals + Math.floor(this.count("wheat") / 3) <
      reserve + Number(b.food < 20);
    const seen = new Set<string>();
    for (const stop of [point(this.base.chest), this.table, this.home]) {
      if (!needFood() && enoughWood()) break;
      this.report((this.stage = "屋内の収納で食料と木材を確認"));
      await this.walk(stop, 2);
      const eye = b.entity.position.offset(0, 1.62, 0);
      const stores = new Map<string, Vec3>();
      for (let i = 0; i < 100; i++)
        for (const slope of [-1, -0.6, -0.3, -0.12, 0, 0.1, 0.35]) {
          const a = (i * Math.PI) / 50;
          const hit = this.ray(
            eye,
            new Vec3(Math.sin(a), slope, Math.cos(a)).normalize(),
            12,
          );
          if (
            hit &&
            (hit.name === "chest" || hit.name === "barrel") &&
            this.allowed(hit.position) &&
            hit.position.distanceTo(this.table) < 13
          )
            stores.set(hit.position.toString(), hit.position);
        }
      for (const [key, p] of stores) {
        if (seen.has(key) || (!needFood() && enoughWood())) continue;
        seen.add(key);
        await this.attempt(p, 2).catch(() => this.check());
        if (!this.see(p) || !this.indoor(this.pos)) continue;
        const chest = await b.openContainer(this.block(p));
        try {
          await this.wait(250);
          const stock = chest.containerItems();
          if (needFood())
            for (const name of [...foods, "wheat"]) {
              const item = stock.find((i) => i.name === name);
              if (!item || (name === "wheat" && item.count < 3)) continue;
              this.check(p);
              await chest.withdraw(
                item.type,
                null,
                Math.min(item.count, name === "wheat" ? 12 : 4),
              );
              break;
            }
          if (needFood() && !this.count("bone_meal") && !this.count("bone")) {
            const fertilizer = stock.find((i) =>
              ["bone_meal", "bone"].includes(i.name),
            );
            if (fertilizer) {
              this.check(p);
              await chest.withdraw(
                fertilizer.type,
                null,
                Math.min(fertilizer.count, fertilizer.name === "bone" ? 2 : 6),
              );
            }
          }
          if (
            needFood() &&
            this.count("shears") &&
            !this.leaves() &&
            !this.count("bone_meal")
          ) {
            const flowers = stock.find(
              (i) => i.name === "wildflowers" && i.count > 6,
            );
            if (flowers) {
              this.check(p);
              await chest.withdraw(
                flowers.type,
                null,
                Math.min(12, flowers.count - 2),
              );
            }
          }
          const log = stock.find(
            (i) => i.name.endsWith("_log") && i.count >= 2,
          );
          if (!enoughWood() && log) {
            this.check(p);
            await chest.withdraw(log.type, null, Math.min(log.count, 3));
          }
        } finally {
          await chest.close();
        }
        await this.wait();
      }
    }
    if (!reserve && shortTrip && needFood() && this.shelteredWork()) return;
    if (needFood() && (reserve || b.health < 14 || b.food < 12)) {
      this.begin("補給");
      try {
        if (
          this.base.grove &&
          !enoughWood() &&
          b.health >= 7 &&
          b.food >= 14 &&
          b.time.timeOfDay < 9500
        ) {
          this.begin("木材");
          await this.timber(true);
          this.begin("補給");
        }
        if (
          this.base.field &&
          (reserve ||
            this.count("wheat") >= 1 ||
            this.count("shears") ||
            this.leaves())
        ) {
          if (
            this.base.grove &&
            this.count("iron_pickaxe") &&
            (this.leaves() ||
              this.count("shears") ||
              (this.recovered("raw_iron") >= 5 &&
                this.credit("raw_iron") >= 2)) &&
            !this.count("bone_meal") &&
            !this.count("bone") &&
            this.count("wheat") < 3 &&
            b.health >= 4 &&
            b.food >= 12 &&
            (b.time.timeOfDay < 9000 || this.leaves())
          ) {
            try {
              await this.compost();
            } catch {
              this.check();
              this.report((this.stage = "堆肥化を中断・生育を再確認"));
            }
            await this.walk(this.home);
          }
          let rounds = 0;
          for (let i = 0; i < 12 && needFood(); i++) {
            if (b.time.timeOfDay >= 10800) {
              await this.walk(this.home);
              while (b.time.timeOfDay >= 10800 && b.time.timeOfDay < 11400)
                await this.wait(2000);
              await this.rest();
            }
            if (
              i > 0 &&
              rounds < 2 &&
              (this.count("shears") || this.leaves()) &&
              this.base.grove &&
              b.food >= 12 &&
              b.time.timeOfDay < 8500 &&
              !this.count("bone_meal")
            ) {
              rounds++;
              await this.compost().catch(() => this.check());
            }
            if (this.count("bone")) {
              await this.walk(this.table, 2);
              while (this.count("bone") && this.count("bone_meal") < 6)
                await this.craft("bone_meal");
            }
            await this.harvest(true);
            if (
              !needFood() ||
              (!reserve && !shortTrip && this.canResumeDescent())
            )
              break;
            await this.walk(this.home);
            this.report(
              (this.stage =
                "小麦の生育待ち・" + String(this.count("wheat")) + "/3"),
            );
            await this.rest();
            if (!this.count("bone") && !this.count("bone_meal"))
              await this.wait(Math.min(120000, 45000 * (i + 1)));
          }
        } else await this.harvest();
      } finally {
        await this.walk(this.home);
      }
    }
    if (this.count("wheat") >= 3 && (reserve || !available())) {
      await this.walk(this.table, 2);
      for (let i = 0; i < 4 && this.count("wheat") >= 3; i++)
        await this.craft("bread");
    }
    for (let i = 0; i < 28; i++) {
      const food = available();
      if (food && b.food < 20) {
        await this.equip(food);
        this.report((this.stage = "食事と体力の回復"));
        this.operation = "consume";
        try {
          await consumeHeld(b, food);
        } finally {
          this.operation = null;
        }
      }
      if (b.health >= 16 && b.food >= 10) return;
      if (b.food < 18 && !available()) break;
      await this.wait(2000);
    }
  }
  async timber(nearby = false, forCompost = false, reserve = 0) {
    const timber = this.bot.inventory
      .items()
      .find((i) => i.name.endsWith("_log") && i.count >= 2);
    if (timber && !reserve) await this.mill(timber.name);
    if (!reserve && !forCompost && this.count("stick") >= this.sticksNeeded())
      return;
    this.report((this.stage = "屋外で木材を確保"));
    const b = this.bot;
    const checked = new Set<string>();
    const unsafe = () =>
      nearby
        ? b.health < 7 ||
          b.food < 12 ||
          b.time.timeOfDay >= 10800 ||
          Object.values(b.entities).some(
            (e) =>
              e.type === "hostile" &&
              e.position.distanceTo(b.entity.position) < 12,
          )
        : this.unsafeOutside();
    for (let i = 0; i < (nearby ? 3 : 28); i++) {
      if (unsafe()) {
        this.report((this.stage = "中断して屋内へ退避"));
        await this.walk(this.home);
        await this.rest();
        if (nearby) return;
        await this.provisions();
      }
      const radius = 16 + (i % 7) * 15;
      const probe =
        this.base.grove && i < 3
          ? point(this.base.grove).plus(
              heading(0, this.base.outward + i).scaled(5 * i),
            )
          : point(this.base.entry).plus(
              heading(0, this.base.outward + Math.floor(i / 7)).scaled(radius),
            );
      if (this.allowed(probe)) {
        const timer = setTimeout(() => b.pathfinder.setGoal(null), 11000);
        try {
          await b.pathfinder
            .goto(new goals.GoalNearXZ(probe.x, probe.z, 5))
            .catch(() => this.check());
        } finally {
          clearTimeout(timer);
        }
      }
      if (unsafe()) continue;
      const eye = b.entity.position.offset(0, 1.62, 0);
      const trees = new Map<string, Vec3>();
      for (let k = 0; k < 128; k++) {
        const a = (k * Math.PI) / 64;
        for (const slope of [-0.26, -0.13, 0, 0.13, 0.26, 0.44]) {
          const hit = this.ray(
            eye,
            new Vec3(Math.sin(a), slope, Math.cos(a)).normalize(),
            38,
          );
          if (
            hit &&
            hit.name.endsWith("_log") &&
            this.allowed(hit.position) &&
            hit.position.distanceTo(this.table) > 15
          )
            trees.set([hit.position.x, hit.position.z].join(":"), hit.position);
        }
      }
      this.report(
        (this.stage = "視界の原木を確認・" + String(trees.size) + "本"),
      );
      for (const trunk of [...trees.entries()]
        .filter(([key]) => !checked.has(key))
        .map(([, p]) => p)
        .sort((a, b) => a.distanceTo(eye) - b.distanceTo(eye))
        .slice(0, 8)) {
        if (unsafe()) break;
        checked.add([trunk.x, trunk.z].join(":"));
        try {
          await this.attempt(trunk, 2);
        } catch {
          this.check();
        }
        if (unsafe()) break;
        const log = this.see(trunk);
        if (!log?.endsWith("_log")) continue;
        this.report((this.stage = "木の幹に接近"));
        const leaves = [0, 1, 2, 3, 4, 5, 6].some((y) =>
          dirs.some((d) =>
            this.name(trunk.plus(d).offset(0, y, 0)).endsWith("_leaves"),
          ),
        );
        const foot = [0, -1, -2, -3]
          .map((y) => trunk.offset(0, y, 0))
          .find(
            (p) =>
              this.see(p) === log &&
              this.see(p.offset(0, 1, 0)) === log &&
              ["grass_block", "dirt", "podzol"].includes(
                this.name(p.offset(0, -1, 0)),
              ),
          );
        const structure = dirs.some((d) =>
          [0, 1, -1].some((y) =>
            /planks|stone_bricks|cobblestone|glass|stairs|_door$/u.test(
              this.name(trunk.plus(d).offset(0, y, 0)),
            ),
          ),
        );
        if (
          structure ||
          (!leaves && !foot) ||
          this.pos.distanceTo(this.home) < 10
        ) {
          this.report(
            (this.stage = structure
              ? "建材の可能性・保全"
              : "天然木の根元を再確認"),
          );
          continue;
        }
        this.report((this.stage = "原木を採取"));
        if (this.count("stone_axe")) await this.equip("stone_axe");
        else if (this.count("wooden_axe")) await this.equip("wooden_axe");
        else if (b.heldItem) await b.unequip("hand");
        for (const y of [0, -1, -2, 1, 2, 3, 4]) {
          const cell = trunk.offset(0, y, 0);
          if (
            !this.allowed(cell) ||
            this.see(cell) !== log ||
            cell.equals(this.pos.offset(0, -1, 0))
          )
            continue;
          await b.dig(this.block(cell), true, "raycast");
          await this.wait(220);
        }
        const bottom = foot ?? trunk;
        await this.walk(bottom, 1).catch(() => this.check());
        for (const entity of Object.values(b.entities)) {
          if (
            entity.name !== "item" ||
            entity.getDroppedItem()?.name !== log ||
            entity.position.distanceTo(bottom) > 5
          )
            continue;
          await this.walk(entity.position.floored(), 1).catch(() =>
            this.check(),
          );
        }
        await this.wait(950);
        if (reserve) {
          if (this.count(log) >= reserve) return;
          continue;
        }
        if (this.count(log) >= 2) {
          await this.mill(log);
          return;
        }
      }
    }
    if (!nearby) throw Error("timber");
  }
  async mill(log: string) {
    await this.walk(this.table, 2);
    for (let n = 0; n < 4 && this.count(log) > 0; n++)
      await this.craft(log.replace(/_log$/u, "_planks"));
    while (this.count("stick") < this.sticksNeeded()) await this.craft("stick");
  }
  async baseCamp() {
    this.report((this.stage = "拠点へ戻り以前の鉱石を分離"));
    if (
      this.pos.y < this.home.y - 1 &&
      this.pos.distanceTo(point(this.base.entry)) < 6
    )
      await this.rise();
    await this.walk(this.home);
    if (!this.indoor(this.pos)) throw Error("house");
    await this.rest();
    await this.provisions(true);
    const p = point(this.base.chest);
    await this.walk(p, 2);
    if (this.name(p) !== "chest") throw Error("chest");
    const chest = await this.bot.openContainer(this.block(p));
    try {
      const stone = chest
        .containerItems()
        .find((i) => i.name === "cobblestone");
      if (stone && this.count("cobblestone") < 24) {
        this.check(p);
        await chest.withdraw(
          stone.type,
          null,
          Math.min(stone.count, 24 - this.count("cobblestone")),
        );
      }
      for (const { names, slot } of [
        ...protectiveGear,
        { slot: null, names: swords },
      ]) {
        if (names.some((n) => this.count(n) || (slot && this.worn(slot) === n)))
          continue;
        for (const name of names) {
          const gear = chest.containerItems().find((i) => i.name === name);
          if (!gear) continue;
          this.check(p);
          await chest.withdraw(gear.type, null, 1);
          break;
        }
      }
      const reserve = chest.containerItems().find((i) => i.name === "torch");
      if (reserve && this.count("torch") < 32) {
        this.check(p);
        await chest.withdraw(
          reserve.type,
          null,
          Math.min(reserve.count, 32 - this.count("torch")),
        );
      }
      for (const name of [
        "raw_iron",
        "iron_ingot",
        "coal",
        "diamond",
        "diamond_pickaxe",
        "diorite",
        "granite",
      ]) {
        this.check(p);
        const n = this.count(name);
        const id = this.bot.registry.itemsByName[name]?.id;
        if (n && id !== undefined) await chest.deposit(id, null, n);
      }
    } finally {
      await chest.close();
    }
    await this.wait();
    if (
      this.count("raw_iron") ||
      this.count("iron_ingot") ||
      this.count("diamond") ||
      this.count(pick)
    )
      throw Error("mixed_inventory");
    await this.walk(this.table, 2);
    await this.dress();
    if (!this.count("stone_pickaxe")) {
      if (
        this.count("stick") < 2 &&
        !this.bot.inventory
          .items()
          .some((i) => i.name.endsWith("_planks") && i.count >= 2)
      ) {
        this.begin("木材");
        await this.timber(false, false, 4);
        const log = this.bot.inventory
          .items()
          .find((i) => i.name.endsWith("_log") && i.count >= 4);
        if (!log) throw Error("wood");
        await this.mill(log.name);
      }
      if (this.count("stick") < 2) await this.craft("stick");
      await this.craft("stone_pickaxe");
    }
  }
  async makeLights() {
    if (this.count("torch") >= 12) return;
    this.begin("木材");
    const b = this.bot;
    await this.walk(this.table, 2);
    if (!this.count("stone_axe") && this.count("cobblestone") >= 3) {
      if (this.count("stick") < 4) await this.craft("stick");
      await this.craft("stone_axe");
    }
    // Three charcoal cook cycles per two planks. Reserve enough planks for
    // the sticks and iron smelt even after starting empty-handed.
    const batches = 9;
    const logs = batches + 4;
    const wood = () =>
      b.inventory
        .items()
        .find((i) => i.name.endsWith("_log") && i.count >= logs);
    if (!wood()) await this.timber(false, false, logs);
    await this.walk(this.table, 2);
    const log = wood();
    if (!log) throw Error("charcoal");
    for (let i = 0; i < logs - batches; i++)
      await this.craft(log.name.replace(/_log$/u, "_planks"));
    const p = await this.furnaceSite();
    this.report((this.stage = "原木から木炭を作り、たいまつを補充"));
    await this.walk(p, 2);
    const f = await b.openFurnace(this.block(p));
    try {
      await this.wait(300);
      const output = (): { name: string; count: number } | null =>
        f.outputItem();
      if ([f.inputItem(), f.outputItem(), f.fuelItem()].some(Boolean))
        throw Error("occupied");
      const fuel = b.inventory
        .items()
        .find((i) => i.name.endsWith("_planks") && i.count >= 6);
      if (!fuel) throw Error("fuel");
      await f.putFuel(fuel.type, null, 6);
      this.check(p);
      await f.putInput(log.type, null, batches);
      for (let n = 0; n < 115 && (output()?.count ?? 0) < batches; n++)
        await this.wait(1000);
      if (output()?.name !== "charcoal" || output()?.count !== batches)
        throw Error("charcoal");
      await f.takeOutput();
    } finally {
      await f.close();
    }
    await this.wait(400);
    await this.walk(this.table, 2);
    for (let i = 0; i < batches; i++) {
      if (this.count("stick") < 5) await this.craft("stick");
      await this.craft("torch");
    }
  }
  async cut(v: Vec3) {
    this.check(v);
    const b = this.bot;
    if (this.pos.offset(0, -1, 0).equals(v)) throw Error("footing");
    const name = this.see(v);
    if (!name) return false;
    if (!natural.test(name)) return false;
    const diamond = name.endsWith("diamond_ore"),
      iron = name.endsWith("iron_ore");
    const tool =
      /dirt|grass_block|gravel|sand/u.test(name) && this.count("wooden_shovel")
        ? "wooden_shovel"
        : diamond
          ? "iron_pickaxe"
          : ["stone_pickaxe", "iron_pickaxe", "wooden_pickaxe"].find((n) =>
              this.count(n),
            );
    if (diamond && !this.count("iron_pickaxe")) return false;
    if (!tool || !this.count(tool)) throw Error("tools");
    await this.equip(tool);
    const block = this.block(v);
    if (!block.canHarvest(b.heldItem?.type ?? null)) return false;
    if (this.see(v) !== name || !b.canDigBlock(block)) throw Error("harvest");
    const item = diamond ? "diamond" : "raw_iron";
    const before = this.count(item);
    const uncontested = (iron || diamond) && !this.competing(item);
    if (iron || diamond) {
      this.report(
        (this.stage = diamond
          ? "露出したダイヤ鉱石を採掘"
          : "露出した鉄鉱石を採掘"),
      );
      this.observed.push({
        v,
        item: diamond ? "diamond" : "raw_iron",
        at: Date.now(),
      });
    }
    try {
      await b.dig(block, true, "raycast");
    } catch (error) {
      this.check();
      if (iron || diamond) this.observed.pop();
      if (
        error instanceof Error &&
        (error.message === "Block not in view" ||
          error.message === "Digging aborted")
      )
        return false;
      throw error;
    }
    await this.wait(130);
    if (this.name(v) === name && !/gravel|sand/u.test(name))
      throw Error("dig_rejected");
    if (diamond) this.mined.diamond++;
    if (iron) this.mined.raw_iron++;
    if (uncontested) {
      this.pending = { v, item, at: Date.now(), before };
      await this.wait(460);
      this.confirmGain();
    }
    return true;
  }
  observed: { v: Vec3; item: string; at: number }[] = [];
  mined = { diamond: 0, raw_iron: 0 };
  pickups = { diamond: 0, raw_iron: 0 };
  // Some protocol builds deliver inventory updates without a typed itemDrop.
  // Keep independent counters. A slot delta must never add to an entity receipt.
  gains = { diamond: 0, raw_iron: 0 };
  pending?:
    | { v: Vec3; item: "diamond" | "raw_iron"; at: number; before: number }
    | undefined;
  competing(item: string) {
    const b = this.bot;
    return Object.values(b.entities).some(
      (e) =>
        e.id !== b.entity.id &&
        e.position.distanceTo(b.entity.position) < 6 &&
        (e.type === "player" ||
          (e.name === "item" && e.getDroppedItem()?.name === item)),
    );
  }
  confirmGain() {
    const proof = this.pending;
    if (!proof) return;
    const { v, item, at, before } = proof;
    const now = this.count(item);
    if (now === before && Date.now() - at <= 4000) return;
    this.pending = undefined;
    if (
      Date.now() - at > 4000 ||
      v.distanceTo(this.pos) > 5 ||
      this.bot.currentWindow ||
      this.competing(item)
    )
      return;
    if (
      before === this.recovered(item) &&
      now === before + 1 &&
      now <= this.mined[item]
    )
      this.gains[item] = now;
  }
  recovered(item: "diamond" | "raw_iron") {
    return Math.min(
      this.mined[item],
      Math.max(this.gains[item], this.pickups[item]),
    );
  }
  evidence() {
    const b = this.bot;
    const drops = new Map<number, "diamond" | "raw_iron">();
    const onDrop = (e: Bot["entity"]) => {
      const item = e.getDroppedItem()?.name;
      if (
        (item === "diamond" || item === "raw_iron") &&
        this.observed.some(
          (o) =>
            o.item === item &&
            Date.now() - o.at < 4000 &&
            o.v.offset(0.5, 0.5, 0.5).distanceTo(e.position) < 1.5,
        )
      )
        drops.set(e.id, item);
    };
    const onCollect = (who: Bot["entity"], e: Bot["entity"]) => {
      const item = drops.get(e.id);
      if (item && who.id === b.entity.id) this.pickups[item]++;
      drops.delete(e.id);
    };
    b.on("itemDrop", onDrop);
    b.on("playerCollect", onCollect);
    return () => {
      b.off("itemDrop", onDrop);
      b.off("playerCollect", onCollect);
    };
  }
  credit(item: "diamond" | "raw_iron") {
    this.confirmGain();
    return Math.min(this.recovered(item), this.count(item));
  }
  private ironGoal = 3;
  target(item: Resource) {
    return item === "diamond" ? 3 : this.ironGoal;
  }
  async survey(item: "diamond" | "raw_iron") {
    const re = item === "diamond" ? /diamond_ore$/u : /iron_ore$/u;
    for (
      let pass = 0;
      pass < 8 && this.credit(item) < this.target(item);
      pass++
    ) {
      const here = this.pos;
      let found = false;
      for (const d of dirs) {
        const cells = [
          here.plus(d),
          here.plus(d.scaled(2)),
          here.plus(d).plus(new Vec3(d.z, 0, -d.x)),
        ];
        for (const center of cells)
          for (const dy of [1, 0, 2, -1]) {
            const p = center.offset(0, dy, 0);
            if (!this.allowed(p) || !re.test(this.see(p) ?? "")) continue;
            if (this.trail.some((q) => q.offset(0, -1, 0).equals(p))) continue;
            if (!(await this.cut(p))) continue;
            found = true;
            await this.wait(650);
            if (
              this.credit(item) < this.target(item) &&
              p.distanceTo(here) <= 1.5 &&
              air.test(this.name(center)) &&
              air.test(this.name(center.offset(0, 1, 0))) &&
              natural.test(this.name(center.offset(0, -1, 0)))
            ) {
              await this.walk(center);
              await this.wait(400);
              await this.walk(here);
            }
            if (this.credit(item) >= this.target(item)) return;
          }
      }
      if (!found) break;
    }
  }
  trail: Vec3[] = [];
  async guardDrop(here: Vec3, d: Vec3) {
    // Close the gap at the level of our footing before trying another turn.
    const floor = here.offset(0, -1, 0);
    const gap = floor.plus(d);
    if (
      !this.pos.equals(here) ||
      !this.allowed(gap) ||
      !this.allowed(floor) ||
      !this.count("cobblestone") ||
      !air.test(this.name(gap)) ||
      !natural.test(this.name(floor))
    )
      return;
    await this.equip("cobblestone");
    this.check(gap);
    await this.bot.placeBlock(this.block(floor), d).catch(() => this.check());
    await this.wait(200);
  }
  async step(d: Vec3, descend: boolean) {
    const here = this.pos;
    const next = here.plus(d);
    const q = descend ? next.offset(0, -1, 0) : next;
    if (
      this.trail.some(
        (p) => p.x === q.x && p.z === q.z && Math.abs(p.y - q.y) < 4,
      )
    )
      return false;
    for (const y of descend ? [1, 0, -1] : [1, 0]) {
      const v = next.offset(0, y, 0);
      if (!this.allowed(v)) return false;
      for (let k = 0; k < 5 && !air.test(this.name(v)); k++)
        if (!(await this.cut(v))) return false;
      if (!air.test(this.name(v))) return false;
    }
    if (!this.allowed(q) || this.danger()) return false;
    if (!natural.test(this.name(q.offset(0, -1, 0)))) {
      await this.guardDrop(here, d);
      return false;
    }
    if (!air.test(this.name(q)) || !air.test(this.name(q.offset(0, 1, 0))))
      return false;
    if (
      this.bot.health < 12 &&
      this.trail.length > 6 &&
      ![2, 3, 4].some((dy) => natural.test(this.name(q.offset(0, dy, 0))))
    )
      return false;
    // Falling gravel may fill the excavated step after the first block update.
    await this.wait(260);
    for (let pass = 0; pass < 3; pass++) {
      if (!this.pos.equals(here)) return false;
      if (!natural.test(this.name(q.offset(0, -1, 0))) || this.danger()) {
        if (!this.danger()) await this.guardDrop(here, d);
        return false;
      }
      if (!air.test(this.name(q)) || !air.test(this.name(q.offset(0, 1, 0))))
        return false;
      try {
        await this.attempt(q);
      } catch {
        this.check();
        if (this.pos.equals(q)) break;
        if (!this.pos.equals(here)) throw Error("off_trail");
        await this.wait(400);
        continue;
      }
      break;
    }
    if (!this.pos.equals(q)) return false;
    this.trail.push(q);
    if (this.trail.length % (this.bot.health < 12 ? 7 : 10) === 0)
      await this.light(here);
    return true;
  }
  async back() {
    this.report((this.stage = "明かりをたどり拠点へ帰還"));
    for (let i = this.trail.length - 1; i > 0;) {
      // Take the first two steps back along the known route before batching.
      if (
        i <= 10 &&
        i > 5 &&
        this.bot.time.timeOfDay >= 11400 &&
        this.bot.time.timeOfDay < 23200 &&
        !this.danger()
      ) {
        this.report((this.stage = "坑口の手前で夜明けを待つ"));
        while (
          this.bot.time.timeOfDay >= 11400 &&
          this.bot.time.timeOfDay < 23200 &&
          !this.danger()
        )
          await this.wait(2000);
        this.report((this.stage = "明かりをたどり拠点へ帰還"));
      }
      const next = Math.max(0, i - (i >= this.trail.length - 2 ? 1 : 5));
      try {
        await this.attempt(this.trail[next] ?? this.pos);
        i = next;
      } catch {
        const q = this.trail[i - 1];
        if (!q) throw Error("trail");
        if (q.y > this.pos.y) await this.jump(q);
        await this.walk(q);
        i--;
      }
    }
    await this.walk(this.table, 2);
  }
  knownSteps: Vec3[] = [];
  async retrace() {
    const start = this.knownSteps[0];
    if (!start || start.distanceTo(point(this.base.entry)) > 1)
      throw Error("entrance");
    this.report((this.stage = "前回の坑道をたどる"));
    await this.walk(start);
    this.trail = [start];
    for (let i = 1; i < this.knownSteps.length;) {
      if (this.danger() || this.bot.health < 12 || this.bot.food < 12) break;
      const next = this.knownSteps.slice(i, i + 5);
      let last = this.pos;
      for (const p of next) {
        if (
          !this.allowed(p) ||
          p.distanceTo(last) > 1.45 ||
          !air.test(this.name(p)) ||
          !air.test(this.name(p.offset(0, 1, 0))) ||
          !natural.test(this.name(p.offset(0, -1, 0)))
        )
          break;
        last = p;
      }
      if (last.equals(this.pos)) break;
      const count = next.indexOf(last) + 1;
      await this.walk(last);
      this.trail.push(...next.slice(0, count));
      i += count;
      if (count < next.length) break;
    }
  }
  async branchAway(rejected: Set<string>) {
    if (this.trail.length < 16 || this.danger()) return false;
    this.report((this.stage = "通った道を戻り別の枝から探索"));
    for (let turn = 0; turn < 10; turn++) {
      const last = this.trail.at(-1);
      const prev = this.trail.at(-2);
      if (
        !last ||
        !prev ||
        !last.equals(this.pos) ||
        !this.allowed(prev) ||
        this.danger()
      )
        return false;
      if (
        !natural.test(this.name(prev.offset(0, -1, 0))) ||
        !air.test(this.name(prev)) ||
        !air.test(this.name(prev.offset(0, 1, 0)))
      )
        return false;
      await this.walk(prev);
      if (!this.pos.equals(prev)) return false;
      rejected.add(last.toString());
      this.trail.pop();
    }
    return true;
  }
  async search(item: "diamond" | "raw_iron") {
    const label = item === "diamond" ? "ダイヤ" : "鉄";
    if (!this.trail.length && this.knownSteps.length) await this.retrace();
    if (this.trail.length === 0) {
      await this.walk(point(this.base.entry), 1);
      this.trail = [this.pos];
    } else if (!this.trail.at(-1)?.equals(this.pos)) throw Error("off_trail");
    let course = this.base.outward;
    const depth = item === "diamond" ? -54 : 16;
    const prev = this.trail.at(-2);
    if (prev?.y === this.pos.y && this.pos.y === depth) {
      const dir = dirs.findIndex((d) => prev.plus(d).equals(this.pos));
      if (dir >= 0) course = dir;
    }
    const rejected = new Set<string>();
    let forks = 0;
    for (let i = this.trail.length - 1; i < 380; i++) {
      this.check();
      if (
        this.bot.health < 12 ||
        this.bot.food < 12 ||
        this.danger() ||
        !this.carried().ready(item, false)
      )
        break;
      if (this.bot.food <= 16 && this.carried().meals > 1) {
        const meal = provisions.find((n) => this.count(n));
        if (!meal) break;
        const before = this.bot.food;
        try {
          await this.equip(meal);
          this.check();
          await consumeHeld(this.bot, meal);
          await this.wait();
        } catch {
          this.check();
          break;
        }
        if (this.danger() || this.bot.food <= before) break;
      }
      await this.survey(item);
      if (this.credit(item) >= this.target(item)) break;
      if (
        !this.count("stone_pickaxe") &&
        (!this.count("iron_pickaxe") || item === "raw_iron")
      )
        break;
      if (this.bot.inventory.emptySlotCount() < 3) break;
      this.report(
        (this.stage =
          label +
          "を探索・Y" +
          String(this.pos.y) +
          "・回収" +
          String(this.credit(item)) +
          "/" +
          String(this.target(item))),
      );
      const down = this.pos.y > depth;
      let stepped = false;
      for (const turn of [0, 1, 3]) {
        const d = heading(down ? i : 0, course + turn);
        if (
          rejected.has(
            this.pos
              .plus(d)
              .offset(0, down ? -1 : 0, 0)
              .toString(),
          )
        )
          continue;
        if (await this.step(d, down)) {
          course = (course + turn) % 4;
          stepped = true;
          break;
        }
      }
      if (!stepped) {
        if (
          item !== "diamond" ||
          forks >= 5 ||
          !(await this.branchAway(rejected))
        )
          break;
        forks++;
        course = (course + 1) % 4;
      }
    }
    await this.wait(700);
    this.begin(item === "diamond" ? "ダイヤ搬送" : "鉄搬送");
    await this.back();
    this.knownSteps = this.trail;
    this.trail = [];
  }
  async prepareTrip(item: Resource) {
    const iron = item === "raw_iron";
    this.begin("補給");
    this.report((this.stage = "出発前に装備・携行食・照明を確認"));
    await this.dress();
    await this.makeLights();
    if (iron && !this.carried().sword && !this.count("stone_sword")) {
      await this.walk(this.table, 2);
      if (!this.count("stick")) await this.craft("stick");
      await this.craft("stone_sword");
    }
    await this.provisions(iron, iron ? 2 : 4);
    if (
      !this.carried().ready(item, true) ||
      this.bot.health < 14 ||
      this.bot.food < 14 ||
      this.danger()
    )
      throw Error("expedition_kit");
  }
  async acquire(item: "raw_iron" | "diamond") {
    if (item === "raw_iron") this.ironGoal = this.carried().iron;
    for (let trip = 0; trip < 4; trip++) {
      if (!this.trail.length) await this.prepareTrip(item);
      const size = this.knownSteps.length;
      this.begin(item === "raw_iron" ? "鉄採掘" : "ダイヤ採掘");
      await this.search(item);
      if (this.credit(item) >= this.target(item)) return;
      if (
        trip === 3 ||
        (this.knownSteps.length <= size &&
          this.carried().ready(item, false) &&
          this.bot.food >= 12 &&
          this.bot.health >= 12)
      )
        break;
      await this.walk(this.home);
      while (
        this.bot.time.timeOfDay >= 10500 &&
        this.bot.time.timeOfDay < 11400
      )
        await this.wait(2000);
      await this.rest();
      await this.unload();
      await this.provisions(item === "raw_iron");
      await this.walk(this.table, 2);
      while (
        this.count("stone_pickaxe") < 2 &&
        this.count("cobblestone") >= 3 &&
        this.count("stick") >= (item === "diamond" ? 4 : 6)
      )
        await this.craft("stone_pickaxe");
    }
    throw Error("resupply");
  }
  async light(previous: Vec3) {
    if (
      !this.count("torch") ||
      this.name(previous) !== "air" ||
      !this.allowed(previous)
    )
      return;
    const floor = previous.offset(0, -1, 0);
    if (!natural.test(this.name(floor))) return;
    await this.equip("torch");
    await this.bot
      .placeBlock(this.block(floor), new Vec3(0, 1, 0))
      .catch(() => this.check());
    await this.wait();
  }

  async furnaceSite() {
    let site = dirs
      .map((d) => this.table.plus(d))
      .find((p) => this.allowed(p) && this.name(p) === "furnace");
    if (!site) {
      if (!this.count("furnace")) await this.craft("furnace");
      const cell = dirs
        .map((d) => this.table.plus(d))
        .find(
          (p) =>
            this.allowed(p) &&
            this.name(p) === "air" &&
            !this.pos.equals(p) &&
            this.block(p.offset(0, -1, 0)).boundingBox === "block" &&
            this.name(p.offset(0, 1, 0)) === "air" &&
            this.pos.distanceTo(p) < 3.5 &&
            !dirs.some((d) => this.name(p.plus(d)).endsWith("_door")),
        );
      if (!cell) throw Error("furnace_space");
      await this.equip("furnace");
      await this.bot.placeBlock(
        this.block(cell.offset(0, -1, 0)),
        new Vec3(0, 1, 0),
      );
      await this.wait();
      site = cell;
    }
    await this.walk(site, 2);
    if (this.name(site) !== "furnace") throw Error("furnace");
    return site;
  }
  async smelt(need = this.carried().iron) {
    const kit = this.carried();
    const equipment = kit.craft;
    // Two extra ingots are for composting shears only after the new
    // pickaxe has already been made. Never divert the departure budget.
    if (
      need === 2
        ? !this.count("iron_pickaxe") || this.recovered("raw_iron") < 5
        : need !== kit.iron
    )
      throw Error("iron_budget");
    if (
      this.credit("raw_iron") < need ||
      this.credit("raw_iron") !== this.count("raw_iron") ||
      this.count("iron_ingot") !== 0
    )
      throw Error("iron_origin");
    const units = Math.ceil(need / 1.5);
    const planks =
      units + (equipment.includes("shield") && need !== 2 ? 6 : 0) + 4;
    const enough = () =>
      this.bot.inventory
        .items()
        .some((i) => i.name.endsWith("_planks") && i.count >= planks);
    if (!enough() && need !== 2) {
      const logs = Math.ceil(planks / 4);
      const wood = () =>
        this.bot.inventory
          .items()
          .find((i) => i.name.endsWith("_log") && i.count >= logs);
      if (!wood()) await this.timber(false, false, logs);
      const log = wood();
      if (!log) throw Error("fuel");
      await this.walk(this.table, 2);
      for (let i = 0; i < logs; i++)
        await this.craft(log.name.replace(/_log$/u, "_planks"));
    }
    this.report((this.stage = "拠点で鉄を精錬"));
    await this.walk(this.table, 2);
    const site = await this.furnaceSite();
    const f = await this.bot.openFurnace(this.block(site));
    try {
      await this.wait(300);
      const output = (): { count: number; name: string } | null =>
        f.outputItem();
      if ([f.inputItem(), f.outputItem(), f.fuelItem()].some(Boolean))
        throw Error("occupied");
      const fuel = this.bot.inventory
        .items()
        .find(
          (i) =>
            (need === 2 && i.name === "coal") ||
            (i.name.endsWith("_planks") && i.count >= units),
        );
      if (!fuel) throw Error("fuel");
      await f.putFuel(fuel.type, null, fuel.name === "coal" ? 1 : units);
      this.check();
      const raw = this.bot.registry.itemsByName.raw_iron;
      if (!raw) throw Error("raw_iron");
      await f.putInput(raw.id, null, need);
      this.operation = "精錬";
      for (let k = 0; k < need * 11 + 20 && (output()?.count ?? 0) < need; k++)
        await this.wait(1000);
      if (output()?.name !== "iron_ingot" || output()?.count !== need)
        throw Error("smelt");
      await f.takeOutput();
    } finally {
      this.operation = null;
      await f.close();
    }
    await this.wait();
    await this.walk(this.table, 2);
    if (need === 2) {
      if (this.count("iron_ingot") !== 2) throw Error("shear_ingots");
      await this.craft("shears");
      return;
    }
    this.report((this.stage = "鉄のツルハシを作成"));
    if (this.count("stick") < 4) await this.craft("stick");
    if (this.count("iron_ingot") !== need) throw Error("smelt_delta");
    this.begin("鉄工具");
    await this.craft("iron_pickaxe");
    for (const item of equipment) {
      this.report((this.stage = "深部探索の装備を製作・" + item));
      await this.craft(item);
    }
    await this.dress();
  }

  stock() {
    return {
      diamond: this.count("diamond"),
      pickaxes: this.count(pick),
      sticks: this.count("stick"),
    };
  }
  async finish() {
    const before = this.stock(),
      credited = this.credit("diamond");
    if (before.diamond !== credited || credited < 3) throw Error("origin");
    this.report((this.stage = "採掘したダイヤでツルハシを作成"));
    await this.craft(pick);
    if (!crafted(before, this.stock(), credited)) throw Error("unverified");
    this.made = true;
    this.begin("帰宅");
    await this.walk(this.home);
    await this.equip(pick);
    await this.wait(1800);
    if (
      !this.pos.equals(this.home) ||
      !this.indoor(this.pos) ||
      !this.count(pick) ||
      this.bot.heldItem?.name !== pick
    )
      throw Error("return");
    this.arrived = true;
    this.begin("完了");
    this.report((this.stage = "ダイヤのツルハシを所持・屋内帰還済み"));
  }
  async run(signal: AbortSignal, report: (label: string) => void) {
    this.signal = signal;
    this.report = report;
    this.active = true;
    const b = this.bot;
    const stop = () => {
      b.pathfinder.setGoal(null);
      b.clearControlStates();
      if (digging(b.targetDigBlock)) b.stopDigging();
      if (b.currentWindow) void b.closeWindow(b.currentWindow);
    };
    const lost = () => {
      this.lost = true;
      stop();
    };
    b.once("death", lost);
    b.once("end", lost);
    const release = this.evidence();
    signal.addEventListener("abort", stop, { once: true });
    try {
      this.check();
      if (
        this.count("iron_pickaxe") &&
        this.recovered("raw_iron") >= 3 &&
        this.knownSteps.length
      ) {
        if (
          this.count(pick) ||
          this.count("diamond") ||
          !this.indoor(this.pos) ||
          this.pos.distanceTo(this.home) > 14
        )
          throw Error("invalid_return");
        await this.walk(this.home);
        await this.rest();
        await this.continueMining();
        return;
      }
      if (
        this.credit("raw_iron") >= 3 &&
        this.credit("raw_iron") >= this.carried().iron
      ) {
        if (
          this.count(pick) ||
          this.count("diamond") ||
          this.count("iron_ingot") ||
          this.count("iron_pickaxe") ||
          !this.indoor(this.pos) ||
          this.pos.distanceTo(this.home) > 14
        )
          throw Error("invalid_return");
        await this.walk(this.home);
        await this.rest();
        await this.completeIron();
        return;
      }
      if (this.trail.length) {
        if (
          this.count("diamond") ||
          this.count("raw_iron") ||
          this.count("iron_ingot") ||
          this.count(pick) ||
          !this.trail.at(-1)?.equals(this.pos) ||
          !this.trail.every(
            (q, i) =>
              this.allowed(q) &&
              (!i
                ? q.distanceTo(point(this.base.entry)) <= 1
                : q.distanceTo(this.trail[i - 1] ?? q) <= 1.45),
          )
        )
          throw Error("unverified_trail");
      } else {
        if (
          this.base.grove &&
          this.pos.distanceTo(point(this.base.grove)) <= 16 &&
          b.time.timeOfDay < 9500 &&
          this.count("wooden_axe") &&
          this.count("stick") < this.sticksNeeded()
        ) {
          this.begin("木材");
          await this.timber(true);
        }
        await this.baseCamp();
        this.begin("木材");
        await this.timber();
        await this.walk(this.table, 2);
        this.begin("石工具");
        this.report((this.stage = "予備の石のツルハシを準備"));
        while (this.count("stone_pickaxe") < 3)
          await this.craft("stone_pickaxe");
        await this.makeLights();
        await this.walk(this.home);
        while (b.time.timeOfDay >= 9500 && b.time.timeOfDay < 11400)
          await this.wait(2000);
        await this.rest();
      }
      await this.acquire("raw_iron");
      await this.completeIron();
    } finally {
      b.off("death", lost);
      b.off("end", lost);
      this.active = false;
      release();
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
  async completeIron() {
    this.begin("精錬");
    await this.smelt();
    while (this.count("stone_pickaxe") < 3 && this.count("cobblestone") >= 3) {
      if (this.count("stick") < 4) await this.craft("stick");
      await this.craft("stone_pickaxe");
    }
    if (this.count("torch") < 24) {
      const p = point(this.base.chest);
      await this.walk(p, 2);
      const chest = await this.bot.openContainer(this.block(p));
      try {
        await this.wait(300);
        const torch = chest.containerItems().find((i) => i.name === "torch");
        if (torch) {
          this.check(p);
          await chest.withdraw(
            torch.type,
            null,
            Math.min(torch.count, 32 - this.count("torch")),
          );
        }
      } finally {
        await chest.close();
      }
    }
    await this.continueMining();
  }
  async unload() {
    const b = this.bot;
    if (b.inventory.emptySlotCount() >= 12) return;
    const p = point(this.base.chest);
    await this.walk(p, 2);
    if (!this.see(p) || !this.indoor(this.pos)) return;
    const chest = await b.openContainer(this.block(p));
    try {
      await this.wait(250);
      for (const n of [
        "cobblestone",
        "andesite",
        "granite",
        "diorite",
        "gravel",
        "raw_copper",
        "cobbled_deepslate",
        "tuff",
      ]) {
        const count = this.count(n) - (n === "cobblestone" ? 32 : 0);
        const item = b.inventory.items().find((i) => i.name === n);
        if (!item || count <= 0) continue;
        const capacity = chest.slots
          .slice(0, chest.inventoryStart)
          .reduce(
            (a, i) =>
              a +
              (!i
                ? item.stackSize
                : i.type === item.type
                  ? i.stackSize - i.count
                  : 0),
            0,
          );
        if (capacity > 0) {
          this.check(p);
          await chest.deposit(item.type, null, Math.min(count, capacity));
        }
      }
    } finally {
      await chest.close();
    }
  }
  async continueMining() {
    const b = this.bot;
    await this.unload();
    if (b.health < 12 || b.food < 12 || b.time.timeOfDay >= 10800) {
      await this.walk(this.home);
      await this.rest();
      await this.provisions();
    }
    if (b.time.timeOfDay >= 10500) {
      await this.walk(this.home);
      while (b.time.timeOfDay >= 10500 && b.time.timeOfDay < 11400)
        await this.wait(2000);
      await this.rest();
    }
    // Branch near the far end of the already travelled iron gallery.
    const end = this.knownSteps.findLastIndex((p) => p.y === 16);
    if (end >= 0) {
      const from = this.knownSteps[end - 6]?.y === 16 ? end - 6 : end;
      this.knownSteps = this.knownSteps.slice(0, from + 1);
    }
    await this.acquire("diamond");
    this.begin("製作");
    await this.finish();
  }
}
