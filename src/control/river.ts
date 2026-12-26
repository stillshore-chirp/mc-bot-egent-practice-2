import type { PlayerOperation } from "../minecraft/player-body.js";
import { key, type Point } from "../minecraft/survey.js";
import { cell } from "./gallery.js";
import { distance, offset } from "./homestead.js";
import type { RoomState } from "./model.js";
import {
  allowed,
  offLimits,
  supportTable,
  type World,
  type Context,
} from "./planning.js";
import type { Execute } from "./room.js";
import type { Stores } from "./storage.js";

type Travel = Extract<PlayerOperation, { kind: "move_to" }>;
interface Crossing {
  width: number;
  bank: Point;
  landing: Point;
  course: Point;
}
const center = (p: Point) => offset(p, 0.5, 0, 0.5);

const boats = [
  "oak",
  "spruce",
  "birch",
  "jungle",
  "acacia",
  "dark_oak",
  "mangrove",
  "cherry",
  "pale_oak",
].map((w) => w + "_boat");
const minWidth = 12;

// Inspect a level crossing on the dominant axis only. A short canal or
// a target on this bank stays with ordinary walking and path finding.
export function crossing(w: World, c: Context, op: Travel, s: RoomState) {
  const here = cell(c.position),
    goal = cell(op.position);
  const dx = goal.x - here.x,
    dz = goal.z - here.z;
  const span = Math.max(Math.abs(dx), Math.abs(dz));
  if (!w.riverCell || span <= minWidth || Math.abs(here.y - goal.y) > 6) return;
  const course =
    Math.abs(dx) >= Math.abs(dz)
      ? { x: Math.sign(dx), y: 0, z: 0 }
      : { x: 0, y: 0, z: Math.sign(dz) };
  const at = (i: number, j = 0) =>
    offset(here, i * course.x - j * course.z, 0, i * course.z + j * course.x);
  const wet = (i: number) => w.block(offset(at(i), 0, -1, 0)) === "water";
  let start = 1;
  while (start <= Math.min(24, span - minWidth) && !wet(start)) start++;
  if (start > 24 || start > span - minWidth || w.riverCell(here) !== "bank")
    return;
  let end = start;
  while (end <= Math.min(span, 64) && wet(end)) end++;
  if (end - start < minWidth || end > span || end > 64) return;
  const width = end - start,
    bank = at(start - 1),
    landing = at(end);
  const zones = s.zones.filter((z) => z.dimension === c.dimension);
  const dry = (p: Point) => w.riverCell?.(p) === "bank" && !offLimits(p, zones);
  for (let i = 0; i < start; i++) if (!dry(at(i))) return;
  // Prefer an existing deck or dry neck, including a short sideways detour.
  for (const side of [-1, 1]) {
    for (let d = 1; d <= 8; d++) {
      const j = side * d;
      if (!dry(at(start - 1, j))) break;
      let i = start;
      while (i <= end && dry(at(i, j))) i++;
      if (i > end)
        return {
          kind: "walk" as const,
          width,
          via: [bank, at(start - 1, j), at(end, j)],
        };
    }
  }
  const route = { width, bank, landing, course };
  if (!dry(landing) || !dry(at(end + 1)))
    return { kind: "blocked" as const, ...route };
  for (let i = start; i < end; i++)
    for (const j of [-1, 0, 1]) {
      const p = at(i, j);
      if (
        w.riverCell(p) !== "water" ||
        offLimits(p, zones) ||
        offLimits(offset(p, 0, -1, 0), zones)
      )
        return { kind: "blocked" as const, ...route };
    }
  return { kind: "boat" as const, ...route };
}

type Near = ReturnType<NonNullable<World["boats"]>>["nearby"][number];
function launchPoint(r: Crossing) {
  return offset(center(r.bank), r.course.x * 2, -0.2, r.course.z * 2);
}
export function moored(r: Crossing, near: Near[], known: readonly string[]) {
  return near.find(
    (e) =>
      !e.occupied &&
      e.uuid &&
      known.includes(e.uuid) &&
      distance(e.position, launchPoint(r)) < 1.9 &&
      Math.abs(
        (e.position.x - r.bank.x - 0.5) * r.course.z -
          (e.position.z - r.bank.z - 0.5) * r.course.x,
      ) < 0.65,
  );
}

// Only convert unreserved logs of one species, and only if enough for
// a complete boat. Do not break the trip into a second logging mission.
export function boatTimber(w: World, stock: Context["stock"]) {
  for (const hull of boats) {
    const plank = hull.replace(/_boat$/u, "_planks");
    const recipe = w.recipe(hull, stock);
    const need = (recipe?.input[plank] ?? 0) - (stock[plank] ?? 0);
    if (!recipe || need <= 0 || recipe.missing !== need) continue;
    const material = w.recipe(plank, stock);
    if (!material || material.missing || material.count < 1) continue;
    const batches = Math.ceil(need / material.count);
    if (
      Object.entries(material.input).every(
        ([k, n]) => (stock[k] ?? 0) >= batches * n,
      )
    )
      return { item: plank, count: need };
  }
}

export class RiverTravel {
  private retry?: { site: string; until: number };
  async prepare(
    s: RoomState,
    w: World,
    stores: Stores,
    op: Travel,
    dispatch: Execute,
    current: () => boolean,
    save: () => void,
    free: () => Context["stock"],
  ) {
    if (!w.boats || s.mode !== "auto") return true;
    const c = w.context(),
      dimension = c.dimension;
    const route = crossing(w, c, op, s);
    if (!route) return true;
    const live = () =>
      current() &&
      s.mode === "auto" &&
      w.context().dimension === dimension &&
      w.context().health > 0;
    const run: Execute = (action, ...args) =>
      live() && allowed(action, s, dimension)
        ? dispatch(action, ...args)
        : Promise.resolve(null);
    const walk = async (p: Point) => {
      if (key(cell(w.context().position)) === key(p)) return true;
      return (
        !!(await run(
          { kind: "move_to", position: center(p), range: 0.4 },
          "渡河・幅" + String(route.width) + "の岸を進む",
        )) &&
        live() &&
        key(cell(w.context().position)) === key(p)
      );
    };
    if (!live() || !allowed(op, s, dimension) || w.boats().riding !== undefined)
      return false;
    if (route.kind === "walk") {
      for (const p of route.via) if (!(await walk(p))) return false;
      return true;
    }
    if (
      route.kind === "blocked" ||
      s.locks.includes("use") ||
      s.locks.includes("control")
    )
      return false;
    const site = [dimension, key(route.bank), key(route.landing)].join("/");
    if (this.retry?.site === site && this.retry.until > Date.now())
      return false;
    if (!(await walk(route.bank)) || !live()) return false;
    const scene = w.boats.bind(w);
    const own = () => moored(route, scene().nearby, s.launchedBoats ?? []);
    const clear = () =>
      scene().nearby.every((e) => distance(e.position, launchPoint(route)) > 2);
    const valid = () => {
      if (!live()) return false;
      const next = crossing(w, w.context(), op, s);
      return (
        next?.kind === "boat" &&
        key(next.bank) === key(route.bank) &&
        key(next.landing) === key(route.landing)
      );
    };
    let boat = own();
    if (!boat) {
      if (s.locks.includes("equip") || !clear() || !valid()) return false;
      const carried = () => {
        const stock = free();
        return boats.find((name) => stock[name]);
      };
      if (!carried()) {
        stores.refresh(s, w, w.context());
        const take = stores.fetch(w.context(), boats, 1);
        if (take?.op?.kind === "open_window")
          await stores.run(s, w, take, run, live);
      }
      if (!carried()) {
        if (s.locks.includes("craft")) return false;
        const stock = free();
        const ready = boats.find(
          (item) => w.recipe(item, stock)?.missing === 0,
        );
        const timber = ready ? undefined : boatTimber(w, stock);
        if (!ready && !timber) return false;
        const table = supportTable(
          { ...w.context(), stock },
          w,
          s.zones.filter((z) => z.dimension === dimension),
        );
        if (
          table &&
          (table.op?.kind !== "place" ||
            !(await run(table.op, table.phase, "air")))
        )
          return false;
        if (
          timber &&
          (!valid() ||
            !clear() ||
            boatTimber(w, free())?.item !== timber.item ||
            !(await run({ kind: "craft", ...timber }, "渡河用の板材を加工")))
        )
          return false;
        const name = ready ?? timber?.item.replace(/_planks$/u, "_boat");
        if (
          !name ||
          !valid() ||
          !clear() ||
          w.recipe(name, free())?.missing !== 0
        )
          return false;
        if (
          !(await run(
            { kind: "craft", item: name, count: 1 },
            "渡河用のボートを1隻製作",
          ))
        )
          return false;
      }
      const item = carried();
      if (!item || !valid() || !clear()) return false;
      if (
        !(await run(
          { kind: "equip", item, destination: "hand" },
          "渡河用のボートを持つ",
        ))
      )
        return false;
      const target = launchPoint(route);
      const aimed = await run({ kind: "look", target }, "岸から水面を確認");
      if (
        !aimed ||
        aimed.self.equipment.hand?.name !== item ||
        !valid() ||
        !clear()
      )
        return false;
      const count = w.context().stock[item] ?? 0;
      const before = new Set(w.boats().nearby.map((e) => e.id));
      this.retry = { site, until: Date.now() + 60000 };
      await run(
        { kind: "use", target: { kind: "item", offHand: false, holdTicks: 6 } },
        "渡河・幅" + String(route.width) + "の水面に進水",
      );
      if (!live() || (w.context().stock[item] ?? 0) !== count - 1) return false;
      const spawned = w
        .boats()
        .nearby.filter(
          (e) =>
            e.name === item &&
            !before.has(e.id) &&
            distance(e.position, target) < 1,
        );
      const hull = spawned[0];
      if (spawned.length !== 1 || !hull?.uuid) return false;
      s.launchedBoats = [
        hull.uuid,
        ...(s.launchedBoats ?? []).filter((id) => id !== hull.uuid),
      ].slice(0, 8);
      save();
      boat = own();
    }
    if (!boat || !valid()) return false;
    this.retry = { site, until: Date.now() + 60000 };
    if (
      !(await run(
        { kind: "look", target: offset(boat.position, 0, 0.3, 0) },
        "乗船位置を確認",
      )) ||
      !valid() ||
      own()?.id !== boat.id
    )
      return false;
    await run({ kind: "mount", entityId: boat.id }, "自分のボートに乗る");
    if (!live() || w.boats().riding !== boat.id) return false;
    try {
      for (
        let budget = Math.ceil(route.width * 2.5) + 34;
        budget > 0;
        budget -= 100
      ) {
        if (!live() || w.boats().riding !== boat.id) break;
        await run(
          {
            kind: "move_vehicle",
            left: 0,
            forward: 1,
            ticks: Math.min(100, budget),
          },
          "対岸までボートを漕ぐ",
          undefined,
          undefined,
          undefined,
          route.course,
        );
      }
    } finally {
      if (live() && w.boats().riding === boat.id)
        await run({ kind: "dismount" }, "降船して足場を確認");
    }
    if (!live() || w.boats().riding !== undefined) return false;
    const p = cell(w.context().position);
    if (
      distance(p, route.landing) > 2 ||
      w.riverCell?.(route.landing) !== "bank"
    )
      return false;
    // On a reversed approach the server can leave us standing on deck.
    if (
      w.riverCell(p) !== "bank" &&
      (!(await walk(route.landing)) ||
        !live() ||
        w.riverCell(cell(w.context().position)) !== "bank")
    )
      return false;
    delete this.retry;
    return true;
  }
}
