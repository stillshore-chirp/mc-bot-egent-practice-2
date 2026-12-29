import { footingMaterials } from "../minecraft/footing.js";
import { oreTier } from "../minecraft/ore.js";
import type { PlayerBodyObservation as View } from "../minecraft/player-body.js";
import { isAir, key, type Point } from "../minecraft/survey.js";
import { cell, galleryFloor, standingCell, tunnelCrown } from "./gallery.js";
import { supportsPlayer } from "./escape.js";
import { diamondShortage } from "./materials.js";
import { position, type Job, type RoomState, type Stock } from "./model.js";
import {
  approach,
  fieldPlanks,
  move,
  placeStation,
  supportTable,
  type World,
  type Context,
  type Step,
} from "./planning.js";
import { prepareHandles } from "./relay.js";
import { canLoadIron, heat, type Heat } from "./smelting.js";
import type { Stores, Trip } from "./storage.js";

type Work = (Step | Heat | Trip) & { resumeCut?: true };
const sides = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;
const rock =
  /^(?:stone|andesite|diorite|granite|tuff|deepslate|dirt|gravel|grass_block)$/u;
function shift(p: Point, x: number, y: number, z: number) {
  return { x: p.x + x, y: p.y + y, z: p.z + z };
}
const above = (p: Point) => shift(p, 0, 1, 0);
const below = (p: Point) => shift(p, 0, -1, 0);
const strong = ["iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"];
const ordinary = ["stone_pickaxe", "copper_pickaxe"];
function equip(item: string): Step {
  return {
    phase: "採掘具を持ち替える",
    op: { kind: "equip", item, destination: "hand" },
  };
}

function knownGallery(s: RoomState, c: Context) {
  const gallery = s.experience?.passage;
  if (
    !gallery?.walked ||
    s.experience?.dimension !== c.dimension ||
    gallery.at > Date.now() ||
    cell(c.position).y <= gallery.origin.y ||
    Math.abs(gallery.dx) + Math.abs(gallery.dz) !== 1
  )
    return;
  const length = gallery.walkedTo ?? 0;
  const p = shift(gallery.origin, length * gallery.dx, 0, length * gallery.dz);
  if (position.safeParse(p).success) return p;
}

// Navigation hints only. Never use a past cut as evidence of inventory or
// an ore location. Confirm the face and footing again on each decision.
export class DiamondSearch {
  // Partial arrival is not success. Give the route another leg only if
  // the best remaining distance improved since the last observation.
  continueDescent(job: Job, s: RoomState, before: Context, after: Context) {
    const face = job.miningFace;
    if (!face || face.route === "spent") return false;
    const { stance, waypoint } = face;
    job.miningFace = { stance, route: "spent" };
    if (job.dimension !== before.dimension || job.dimension !== after.dimension)
      return false;
    const target = waypoint ?? stance;
    const distance = (p: Point) =>
      Math.hypot(p.x - target.x, p.y - target.y, p.z - target.z);
    const remaining = distance(cell(after.position));
    if (remaining === 0) {
      if (waypoint) job.miningFace = { stance, route: "via" };
      return false;
    }
    if (
      remaining <=
      Math.min(face.remaining ?? Infinity, distance(cell(before.position))) - 1
    ) {
      job.miningFace = { ...face, remaining };
      return true;
    }
    // The direct walk stalled. Use a different, verified landing between
    // the two elevations once. Recheck both legs against live terrain.
    const via = !face.route && knownGallery(s, after);
    if (via && via.y > stance.y && via.y < cell(before.position).y) {
      job.miningFace = { stance, waypoint: via, route: "via" };
      return true;
    }
    return false;
  }

  private heading = 0;
  private cut: Point | undefined;
  private dimension: string | undefined;
  // First arrival records the way back through the junction. Backtracking
  // must not turn the child we just left into a new parent.
  private readonly reached = new Map<string, string | undefined>();
  private previous: Point | undefined;
  private level: number | undefined;
  private material: string | undefined;
  private order: number | undefined;
  next(
    j: Job,
    s: RoomState,
    w: World,
    c: Context,
    v: View,
    free: Stock,
    stores: Stores,
    blocked: (p: Point) => boolean,
    noWalk: (p: Point) => boolean,
    eligible: (step: Work | undefined) => boolean,
    drop: (items: string[]) => Step | undefined,
    commit: boolean,
  ): Work | undefined {
    const need = diamondShortage(j, w, c);
    if (!need) return;
    const hand = v.self.equipment.hand;
    const pick = (items: string[]) =>
      items.find(
        (n) =>
          free[n] &&
          [hand, ...v.self.inventory].some(
            (i) => i?.name === n && i.durability !== 0,
          ),
      );
    const iron = pick(strong);
    const stone = pick(ordinary);
    const weak = pick(["wooden_pickaxe"]);
    const take = (names: string[], n: number) => {
      const trip = n > 0 ? stores.fetch(c, names, n) : undefined;
      if (!trip) return;

      // A remote stone cache is not a reason to abandon a local work face.
      if (
        names.includes("cobblestone") &&
        trip.op?.kind === "move_to" &&
        (weak ||
          stone ||
          Object.keys(free).some((k) => k.endsWith("_log") && free[k]))
      )
        return;
      return trip;
    };
    const ready = (a: Work | undefined) => (a && eligible(a) ? a : undefined);
    const product = j.intent.kind === "supply" ? j.intent.item : "diamond";
    const items = product === "diamond" ? ["diamond"] : [product, "diamond"];
    const stock =
      ready(drop(items)) ??
      ready(take([product], product === "diamond" ? need : 1)) ??
      (product !== "diamond" ? ready(take(["diamond"], need)) : undefined);
    if (stock) return stock;
    const zones = s.zones.filter((z) => z.dimension === c.dimension);
    const craft = (name: string): Step | undefined => {
      const r = w.recipe(name, free);
      if (!r || r.missing || !Object.keys(r.input).length) return;
      if (r.table) {
        if (name === "crafting_table") return;
        const table = supportTable({ ...c, stock: free }, w, zones);
        if (table?.ask && free.crafting_table) return;
        if (table?.ask)
          return (
            craft("crafting_table") ??
            fieldPlanks(w, free, 4) ??
            ready(take(["crafting_table"], 1))
          );
        if (table) return table;
      }
      return {
        phase: "加工・" + name,
        op: { kind: "craft", item: name, count: r.count },
      };
    };
    const handles = () => {
      const prep = prepareHandles(w, free);
      return (prep && craft(prep.first)) ?? take(["stick"], 2);
    };
    const ingots = free.iron_ingot ?? 0;
    const raw = free.raw_iron ?? 0;
    const cobble = free.cobblestone ?? 0;
    const canForge = ingots >= 3;
    const missing = Math.max(0, 3 - ingots);
    const held = iron ?? stone ?? weak;
    const tier = iron ? 3 : stone ? 2 : 1;
    const use = (p: Point, name: string, tool: string, phase: string): Step => {
      if (hand?.name !== tool) return equip(tool);
      return {
        ...approach(c, p, { kind: "dig", position: p }, phase),
        expectedBlock: name,
      };
    };
    if (!iron) {
      const gear =
        ready(drop([...strong, "iron_ingot", "raw_iron"])) ??
        ready(take(strong, 1)) ??
        ready(take(["iron_ingot"], missing));
      if (gear) return gear;
      if (!stone && !canForge && raw < missing) {
        const supplies =
          ready(take(ordinary, 1)) ??
          (cobble < 3
            ? (ready(drop(["cobblestone"])) ??
              ready(take(["cobblestone"], 3 - cobble)))
            : undefined);
        if (supplies) return supplies;
      }
      if (canForge || (!stone && (cobble >= 3 || !weak) && raw < missing)) {
        if ((free.stick ?? 0) < 2) return handles();
        const tool = canForge
          ? "iron_pickaxe"
          : cobble >= 3
            ? "stone_pickaxe"
            : "wooden_pickaxe";
        return (
          craft(tool) ??
          (tool === "wooden_pickaxe" ? fieldPlanks(w, free, 3) : undefined)
        );
      }
      if (raw < missing) {
        const stored = ready(take(["raw_iron"], missing - raw));
        if (stored) return stored;
      } else {
        const furnace = w
          .ironSites?.()
          .find(
            (p) =>
              /^(blast_)?furnace$/u.test(w.block(p) ?? "") &&
              !blocked(p) &&
              canLoadIron(s, c, p) &&
              eligible(heat(c, p)) &&
              (!s.smelting || Math.abs(p.y - c.position.y) <= 4),
          );
        if (!furnace) {
          if (free.furnace)
            return placeStation({ ...c, stock: free }, w, zones, "furnace");
          const station =
            craft("furnace") ??
            ready(take(["furnace"], 1)) ??
            (cobble < 8 ? ready(take(["cobblestone"], 8 - cobble)) : undefined);
          if (station) return station;
        } else {
          const fuel = [
            "coal",
            "charcoal",
            ...Object.keys(free).filter((k) => k.endsWith("_planks")),
          ].find(
            (k) =>
              (free[k] ?? 0) >=
              (k.endsWith("_planks") ? Math.ceil(missing / 1.5) : 1),
          );
          if (!fuel)
            return (
              ready(take(["coal", "charcoal"], 1)) ??
              fieldPlanks(w, free, Math.ceil(missing / 1.5))
            );
          return heat(c, furnace, {
            ore: "raw_iron",
            count: missing,
            fuel,
            units: fuel.endsWith("_planks") ? Math.ceil(missing / 1.5) : 1,
          });
        }
      }
    }
    if (!held) return;
    const target = iron ? "diamond_ore" : "iron_ore";
    const floor = standingCell(w, c.position);
    const seen = v.perception.blocks
      .filter(
        (b) => b.position.dimension === c.dimension && b.name.endsWith(target),
      )
      .map((b) => cell(b.position));
    if (iron && !seen.length) seen.push(...(w.diamondSites?.() ?? []));
    if (!iron && stone && !seen.length)
      seen.push(...(w.ironSites?.((_p, n) => n.endsWith("iron_ore")) ?? []));
    // Prefer the lower ore in a column: a drop on the upper surface
    // can otherwise be unreachable under a low ceiling.
    const distance = (p: Point) =>
      Math.hypot(p.x - floor.x, p.y - floor.y, p.z - floor.z);
    seen.sort((a, b) => distance(a) - distance(b));
    // A vein behind the upper half of a wall can already be visible.
    // Finish the opening so drops on the far side are reachable.
    const same =
      this.order === j.id &&
      this.dimension === c.dimension &&
      this.material === target &&
      this.level === floor.y;
    const here = key(floor);
    const opening = same ? this.cut : undefined;
    // A freshly opened column is a one-way continuation from its cutter.
    // Once occupied it is ordinary floor, not a standing invitation to return.
    const arrived = !!opening && key(opening) === here;
    const visited = (p: Point) => same && this.reached.has(key(p));
    const parent = visited(floor)
      ? this.reached.get(here)
      : same && this.previous
        ? key(this.previous)
        : undefined;
    if (commit) {
      if (!same) {
        this.reached.clear();
        this.previous = undefined;
        this.heading = 0;
        this.cut = undefined;
      }
      this.order = j.id;
      this.dimension = c.dimension;
      this.level = floor.y;
      this.material = target;
      if (arrived) this.cut = undefined;
      if (!this.reached.has(here)) this.reached.set(here, parent);
      this.previous = floor;
    }
    const depth = iron ? -54 : 16;
    const digging = stone ?? held;
    const open = (p: Point) =>
      isAir(w.block(p) ?? "") || w.block(p) === "torch";
    const liquid = (p: Point) =>
      /^(lava|water|magma_block)$/u.test(w.block(p) ?? "");
    const canLower = (tread: Point) =>
      floor.y > depth &&
      galleryFloor(w.block(below(tread)) ?? "") &&
      !sides.some(([dx, dz]) => liquid(shift(tread, dx, 0, dz))) &&
      !supportsPlayer(w, c, s, tread);
    const adjacent =
      opening?.y === floor.y &&
      Math.abs(opening.x - floor.x) + Math.abs(opening.z - floor.z) === 1;
    // The exposed vein can be one column farther away. Finish this
    // cut before an approach to that vein takes us past the ceiling.
    if (
      adjacent &&
      open(opening) &&
      open(above(opening)) &&
      ![opening, above(opening), below(opening)].some(blocked) &&
      galleryFloor(w.block(below(opening)) ?? "")
    ) {
      const crown = tunnelCrown(w, opening, blocked, tier);
      if (crown && !supportsPlayer(w, c, s, crown.p)) {
        const step = use(
          crown.p,
          crown.rock,
          oreTier(crown.rock) === 3 ? held : digging,
          "坑道の高さを3段に広げる",
        );
        if (eligible(step)) return step;
      }
    }
    const finishOpening =
      adjacent &&
      isAir(w.block(above(opening)) ?? "") &&
      rock.test(w.block(opening) ?? "");
    for (const p of seen) {
      if (
        finishOpening &&
        Math.abs(p.x - floor.x) + Math.abs(p.z - floor.z) > 1
      )
        continue;
      const name = w.block(p);
      if (
        !name?.endsWith(target) ||
        oreTier(name) > tier ||
        blocked(p) ||
        supportsPlayer(w, c, s, p)
      )
        continue;
      const action = use(
        p,
        name,
        held,
        iron ? "露出したダイヤ鉱石を採掘" : "ツルハシ用の鉄を採掘",
      );
      if (eligible(action)) return action;
    }

    // A trip upstairs for tools or food is not a new mining expedition.
    // Try the last proven stance after nearby ore and supply needs.
    // A missed or interrupted walk must not pin the order to an old route.
    const returnTo = (p: Point, phase: string): Work | undefined => {
      const clear = (q: Point) => {
        const name = w.block(q);
        return (
          name === null ||
          isAir(name) ||
          name === "torch" ||
          name === "wall_torch"
        );
      };
      const support = w.block(below(p));
      if (
        [p, above(p), below(p)].some(blocked) ||
        !clear(p) ||
        !clear(above(p)) ||
        !(support === null || galleryFloor(support))
      )
        return;
      const back = move(p, phase, 0.8);
      if (eligible(back)) return { ...back, resumeCut: true };
    };
    const work = j.miningFace;
    if (
      work &&
      work.route !== "spent" &&
      (floor.y - work.stance.y >= 4 ||
        work.remaining !== undefined ||
        work.route === "via")
    ) {
      const back = work.waypoint
        ? returnTo(work.waypoint, "補給前の採掘位置へ坑道を経由")
        : returnTo(work.stance, "補給前の採掘位置へ戻る");
      if (back) return back;
      if (commit) j.miningFace = { stance: work.stance, route: "spent" };
    }

    // Start a staircase from an exposed wall. Lower only the column we
    // opened, not the floor of a room, a bridge or an existing mine.
    const heading = same ? this.heading : 0;
    const advance = (p: Point) =>
      move(p, p.y < floor.y ? "坑道を一段下る" : "未調査の岩面へ前進", 0.4);
    // In an open room, walk to an observed wall instead of repeatedly
    // choosing a neighbouring tile. Verify the whole level approach,
    // including the last landing, and stop short of the actual cut.
    const approachWall = (): Step | undefined => {
      for (const turn of [0, 1, 3, 2]) {
        const index = (heading + turn) % 4;
        const dir = sides[index];
        if (!dir) continue;
        const [x, z] = dir;
        let landing: Point | undefined;
        for (let n = 1; n <= 48; n++) {
          const p = shift(floor, n * x, 0, n * z),
            head = above(p);
          if ([p, head, below(p)].some(blocked)) break;
          if (!open(p) || !open(head)) {
            const face = open(head) ? p : head;
            if (
              !landing ||
              visited(landing) ||
              !rock.test(w.block(face) ?? "") ||
              !w.visibleFloor?.(above(face)) ||
              !w.visibleFloor(landing, true) ||
              liquid(above(face)) ||
              sides.some(([dx, dz]) => liquid(shift(face, dx, 0, dz)))
            )
              break;
            const walk = move(landing, "空洞の対岸に見える岩面へ", 0.4);
            if (!eligible(walk)) break;
            if (commit) {
              this.heading = index;
              this.cut = undefined;
            }
            return walk;
          }
          if (!galleryFloor(w.block(below(p)) ?? "")) break;
          landing = p;
        }
      }
    };
    let corridor: Step | undefined;
    let crossing: Step | undefined;
    let retreat: Step | undefined;
    for (const turn of [0, 1, 3, 2]) {
      const index = (heading + turn) % 4;
      const dir = sides[index];
      if (!dir) continue;
      const [x, z] = dir;
      const foot = shift(floor, x, 0, z),
        head = above(foot),
        tread = below(foot);
      // The margin around a repair prevents excavation. An intact level
      // passage needs no digging or placement. Still respect reserved sites.
      const protectedColumn = [head, foot, tread].some(blocked);
      if (
        protectedColumn &&
        (!open(head) ||
          !open(foot) ||
          !galleryFloor(w.block(tread) ?? "") ||
          [head, foot, tread].some(noWalk))
      )
        continue;
      const fresh = opening && key(opening) === key(foot);
      const face = !open(head) ? head : !open(foot) ? foot : undefined;
      // If a step would flood the tunnel, keep the level approach
      // available and try the next column.
      const down =
        fresh &&
        !face &&
        !protectedColumn &&
        isAir(w.block(above(head)) ?? "") &&
        canLower(tread);
      const p = face ?? (down && !open(tread) ? tread : undefined);
      let next: Step | undefined;
      if (p) {
        const name = w.block(p) ?? "";
        const required = oreTier(name);
        if (
          !(rock.test(name) || required > 0) ||
          required > tier ||
          !w.visibleFloor?.(above(p)) ||
          supportsPlayer(w, c, s, p) ||
          liquid(above(p)) ||
          sides.some(([dx, dz]) => {
            const neighbor = shift(p, dx, 0, dz);
            return (
              liquid(neighbor) &&
              !(v.self.inWater && key(neighbor) === key(floor))
            );
          })
        )
          continue;

        next = use(
          p,
          name,
          required === 3 ? held : digging,
          face ? "未調査の岩面を掘進" : "下り階段を掘る",
        );
      } else {
        // A bank across a narrow channel is still a work face. Require
        // a visible destination, and observe the new footing before moving.
        if (!down && w.block(tread) === "water" && !crossing) {
          const bank = shift(foot, x, 0, z);
          const face = [above(bank), bank].find(
            (q) => rock.test(w.block(q) ?? "") && w.visibleFloor?.(above(q)),
          );
          const item = footingMaterials.find((n) => free[n]);
          if (
            face &&
            item &&
            ![bank, above(bank), below(bank)].some(blocked) &&
            galleryFloor(w.block(below(bank)) ?? "")
          ) {
            const bridge: Step = {
              phase: "浅瀬に足場を置いて岩面へ渡る",
              op: { kind: "place", item, position: tread },
              expectedBlock: "water",
            };
            if (eligible(bridge)) crossing = bridge;
            else if (
              galleryFloor(w.block(below(tread)) ?? "") &&
              !liquid(above(face))
            ) {
              const reach = use(
                face,
                w.block(face) ?? "",
                digging,
                "対岸の岩面を開く",
              );
              if (eligible(reach)) crossing = reach;
            }
          }
          continue;
        }
        const step = down ? tread : foot;
        if (
          !galleryFloor(w.block(below(step)) ?? "") ||
          !w.visibleFloor?.(step, true)
        )
          continue;
        if (!fresh) {
          const walk = advance(foot);
          if (visited(foot)) {
            if (key(foot) === parent && eligible(walk))
              retreat = { ...walk, phase: "未調査の分岐へ戻る" };
            continue;
          }
          if (!corridor && eligible(walk)) corridor = walk;
          continue;
        }
        next = advance(step);
      }
      if (!eligible(next)) continue;
      if (commit) {
        this.heading = index;
        if (next.op?.kind === "dig") this.cut = foot;
      }
      return next;
    }
    if (crossing) {
      if (commit && crossing.op?.kind === "place") {
        const destination = above(crossing.op.position);
        this.heading = sides.findIndex(
          ([x, z]) => key(shift(floor, x, 0, z)) === key(destination),
        );
        this.cut = undefined;
      }
      return crossing;
    }
    const towardWall = approachWall();
    if (towardWall) return towardWall;
    // After a failed deep return the far end of the gallery may already
    // have failed as a waypoint. Try the separately walked entrance once.
    // Remembering it as the new stance makes the strict height test false
    // after a failed leg, even if the planner is restarted.
    const end = knownGallery(s, c);
    const passage = s.experience?.passage;
    let gallery: Point | undefined;
    if (
      !work ||
      (!work.route &&
        work.remaining === undefined &&
        floor.y - work.stance.y < 4)
    ) {
      gallery = end;
    } else if (
      work.route === "spent" &&
      end &&
      passage?.walkedTo &&
      end.y > work.stance.y
    ) {
      gallery = passage.origin;
    }
    if (gallery && floor.y - gallery.y >= 4) {
      const back = returnTo(gallery, "歩いた坑道から採掘を再開");
      if (back) {
        if (commit) j.miningFace = { stance: gallery };
        return back;
      }
    }
    corridor ??= retreat;
    if (corridor && commit) this.cut = undefined;
    return corridor;
  }
}
