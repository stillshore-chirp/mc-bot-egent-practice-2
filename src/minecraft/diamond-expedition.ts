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
import { indoors } from "./indoor-doors.js";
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
  progress() {
    return {
      phase: this.phase,
      active: this.active,
      health: Math.ceil(this.bot.health * 2) / 2,
      food: this.bot.food,
      wheat: this.count("wheat"),
      bread: this.count("bread"),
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
      await b.pathfinder.goto(
        range
          ? new goals.GoalNear(p.x, p.y, p.z, range)
          : new goals.GoalBlock(p.x, p.y, p.z),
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
      b.health < 6 ||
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
        await this.fertilize(field);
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
        await b.dig(crop, true);
        await this.wait(650);
        if (!this.count(plant) || this.count(crop.name) === 0) {
          await this.attempt(p).catch(() => this.check());
          await this.wait(450);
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
  async provisions(shortTrip = false) {
    const b = this.bot;
    const foods = [
      "bread",
      "cooked_beef",
      "cooked_porkchop",
      "cooked_chicken",
      "baked_potato",
      "carrot",
      "apple",
      "potato",
      "sweet_berries",
      "melon_slice",
    ];
    const available = () => foods.find((n) => this.count(n));
    const enoughWood = () =>
      this.count("stick") >= this.sticksNeeded() ||
      b.inventory.items().some((i) => i.name.endsWith("_log") && i.count >= 2);
    const needFood = () =>
      b.food < 20 && !available() && this.count("wheat") < 3;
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
    if (shortTrip && needFood() && this.shelteredWork()) return;
    if (needFood() && (b.health < 14 || b.food < 12)) {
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
        if (this.base.field && this.count("wheat") >= 1) {
          for (let i = 0; i < 12 && needFood(); i++) {
            if (b.time.timeOfDay >= 10800) {
              await this.walk(this.home);
              while (b.time.timeOfDay >= 10800 && b.time.timeOfDay < 11400)
                await this.wait(2000);
              await this.rest();
            }
            if (this.count("bone")) {
              await this.walk(this.table, 2);
              while (this.count("bone") && this.count("bone_meal") < 6)
                await this.craft("bone_meal");
            }
            await this.harvest(true);
            if (!needFood()) break;
            await this.walk(this.home);
            this.report(
              (this.stage =
                "小麦の生育待ち・" + String(this.count("wheat")) + "/3"),
            );
            await this.rest();
            if (!this.count("bone"))
              await this.wait(Math.min(120000, 45000 * (i + 1)));
          }
        } else await this.harvest();
      } finally {
        await this.walk(this.home);
      }
    }
    if (this.count("wheat") >= 3 && !available()) {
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
          await b.consume();
        } finally {
          this.operation = null;
        }
      }
      if (b.health >= 16 && b.food >= 10) return;
      if (b.food < 18 && !available()) break;
      await this.wait(2000);
    }
    if (b.health < 12 || b.food < 9) throw Error("restock_food");
  }
  async timber(nearby = false) {
    const timber = this.bot.inventory
      .items()
      .find((i) => i.name.endsWith("_log") && i.count >= 2);
    if (timber) await this.mill(timber.name);
    if (this.count("stick") >= this.sticksNeeded()) return;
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
        await this.equip("wooden_axe");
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
    if (!this.count("stone_pickaxe")) {
      if (this.count("stick") < 2) await this.craft("stick");
      await this.craft("stone_pickaxe");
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
    await b.dig(block, true, "raycast");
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
  async survey(item: "diamond" | "raw_iron") {
    const re = item === "diamond" ? /diamond_ore$/u : /iron_ore$/u;
    for (let pass = 0; pass < 8 && this.credit(item) < 3; pass++) {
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
              this.credit(item) < 3 &&
              p.distanceTo(here) <= 1.5 &&
              air.test(this.name(center)) &&
              air.test(this.name(center.offset(0, 1, 0))) &&
              natural.test(this.name(center.offset(0, -1, 0)))
            ) {
              await this.walk(center);
              await this.wait(400);
              await this.walk(here);
            }
            if (this.credit(item) >= 3) return;
          }
      }
      if (!found) break;
    }
  }
  trail: Vec3[] = [];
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
    if (
      !natural.test(this.name(q.offset(0, -1, 0))) ||
      !this.allowed(q) ||
      this.danger()
    )
      return false;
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
      const next = Math.max(0, i - 5);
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
      if (this.danger() || this.bot.health < 7) break;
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
    const minimum =
      this.bot.health < 12 && item === "raw_iron" && this.shelteredWork()
        ? 7
        : 12;
    for (let i = this.trail.length - 1; i < 380; i++) {
      this.check();
      if (
        this.bot.health < minimum ||
        this.bot.food < 8 ||
        this.danger() ||
        (minimum < 12 &&
          (this.bot.time.timeOfDay >= 10500 ||
            this.bot.food < 12 ||
            !this.count("torch")))
      )
        break;
      await this.survey(item);
      if (this.credit(item) >= 3) break;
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
          "/3"),
      );
      const down = this.pos.y > depth;
      let stepped = false;
      for (const turn of [0, 1, 3]) {
        const d = heading(down ? i : 0, course + turn);
        if (await this.step(d, down)) {
          course = (course + turn) % 4;
          stepped = true;
          break;
        }
      }
      if (!stepped) break;
    }
    await this.wait(700);
    this.begin(item === "diamond" ? "ダイヤ搬送" : "鉄搬送");
    await this.back();
    this.knownSteps = this.trail;
    this.trail = [];
  }
  async acquire(item: "raw_iron" | "diamond") {
    for (let trip = 0; trip < 4; trip++) {
      const size = this.knownSteps.length;
      this.begin(item === "raw_iron" ? "鉄採掘" : "ダイヤ採掘");
      await this.search(item);
      if (this.credit(item) >= 3) return;
      if (this.knownSteps.length <= size || trip === 3) break;
      await this.walk(this.home);
      while (
        this.bot.time.timeOfDay >= 10500 &&
        this.bot.time.timeOfDay < 11400
      )
        await this.wait(2000);
      await this.rest();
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

  async smelt() {
    const need = 3;
    if (
      this.credit("raw_iron") < 3 ||
      this.credit("raw_iron") !== this.count("raw_iron") ||
      this.count("iron_ingot") !== 0
    )
      throw Error("iron_origin");
    this.report((this.stage = "拠点で鉄を精錬"));
    await this.walk(this.table, 2);
    let site = dirs
      .map((d) => this.table.plus(d))
      .find((p) => this.see(p) === "furnace");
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
            i.name === "coal" || (i.name.endsWith("_planks") && i.count >= 2),
        );
      if (!fuel) throw Error("fuel");
      await f.putFuel(fuel.type, null, fuel.name === "coal" ? 1 : 2);
      this.check();
      const raw = this.bot.registry.itemsByName.raw_iron;
      if (!raw) throw Error("raw_iron");
      await f.putInput(raw.id, null, need);
      this.operation = "精錬";
      for (let k = 0; k < 55 && (output()?.count ?? 0) < need; k++)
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
    this.report((this.stage = "鉄のツルハシを作成"));
    if (this.count("stick") < 4) await this.craft("stick");
    if (this.count("iron_ingot") !== need) throw Error("smelt_delta");
    this.begin("鉄工具");
    await this.craft("iron_pickaxe");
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
      }
      await this.acquire("raw_iron");
      this.begin("精錬");
      await this.smelt();
      while (this.count("stone_pickaxe") < 2) {
        if (this.count("stick") < 4) await this.craft("stick");
        await this.craft("stone_pickaxe");
      }
      if (b.health < 12 || b.food < 12 || b.time.timeOfDay >= 10800) {
        await this.walk(this.home);
        await this.rest();
        await this.provisions();
      }
      // Leave the horizontal iron branch where the descent ended.
      const foot = this.knownSteps.findIndex((p) => p.y <= 16);
      if (foot >= 0) this.knownSteps = this.knownSteps.slice(0, foot + 1);
      await this.acquire("diamond");
      this.begin("製作");
      await this.finish();
    } finally {
      b.off("death", lost);
      b.off("end", lost);
      this.active = false;
      release();
      signal.removeEventListener("abort", stop);
      stop();
    }
  }
}
