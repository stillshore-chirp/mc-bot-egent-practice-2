import { key, type Point } from "../minecraft/survey.js";
import { cell } from "./gallery.js";
import { offset, reservedSite } from "./homestead.js";
import { furnaceInputs, move, offLimits, type Context } from "./planning.js";
import {
  quarryBeyond,
  quarryCorners,
  quarryStands,
  recessedStone,
} from "./quarry.js";
import { surfaceRoutes } from "./prospect.js";
import type { Action } from "./provision-action.js";
import type {
  Eligible,
  FindDrop,
  PlanDig,
  FindMaterial,
  FindSoil,
  SupplyMemory,
  TotalStock,
} from "./provision-context.js";
import { tool } from "./provision-needs.js";
import {
  equipPick,
  protectedWall,
  type SupplyContext,
} from "./provision-context.js";
import { range } from "./provision-policy.js";
import { surfaceBase } from "./relay.js";
import { canPatch, pavingDemand, repairStep } from "./repair.js";
import { workshopExit } from "./workshop-access.js";
import { sandEdges, sandRadius, soilBanks, supportedLip } from "./yard.js";

export function soilSearch(
  { s, c, zones, w, v, eligible }: SupplyContext,
  {
    workEligible,
    unavailable,
    blockedBanks,
    soilVisits,
  }: {
    workEligible: Eligible;
    unavailable: string[];
    blockedBanks: { p: Point; dimension: string; until: number }[];
    soilVisits: { p: Point; dimension: string; until: number }[];
  },
): FindSoil {
  const bank = (distance: number, connected = false) => {
    const base = surfaceBase(s);
    if (!base || s.locks.includes("dig")) return;
    const restricted = (p: Point) =>
      reservedSite(s, c.dimension, p) || offLimits(p, zones);
    const blocked = (p: Point) =>
      restricted(p) ||
      s.repairs.some(
        (other) =>
          other.dimension === c.dimension && range(p, other.position) < 4,
      ) ||
      blockedBanks.some(
        (b) => b.dimension === c.dimension && range(p, b.p) < 4,
      );
    const reachable = surfaceRoutes(w, c.position, restricted);
    for (const outer of distance > 26 ? [false, true] : [false]) {
      const banks = soilBanks(w, base, c.position, blocked, outer);
      for (const p of banks) {
        if (range(c.position, p) > distance) break;
        if (restricted(p)) continue;
        const op = { kind: "dig", position: p } as const;
        const phase = "段丘の縁で補修用の土を採取";
        const eye = offset(c.position, 0, v.self.eyeHeight, 0);
        const inReach = range(eye, offset(p, 0.5, 0.5, 0.5)) <= 4.5;
        if (!eligible({ op, phase })) continue;
        const expectedBlock = w.block(p) ?? "";
        if (
          inReach &&
          w.visibleFloor?.(offset(p)) !== false &&
          ((!outer && !connected) || reachable(offset(p)))
        )
          return { phase, op, expectedBlock, bank: p };
        // An arrived walk is not a harvest. Prefer a fresh dig even
        // on a visited bank, but do not shuttle back for another walk.
        if (
          soilVisits.some(
            (b) => b.dimension === c.dimension && range(b.p, p) < 3,
          )
        )
          continue;
        // soilBanks verifies the dirt foundation under this open side.
        // Stand beside the face, not on top of the block to be mined.
        const sides = [
          offset(p, 1, 0),
          offset(p, -1, 0),
          offset(p, 0, 0, 1),
          offset(p, 0, 0, -1),
        ]
          .filter(
            (q) =>
              w.block(q) === "air" &&
              w.block(offset(q)) === "air" &&
              !restricted(q),
          )
          .sort((a, b) => range(c.position, a) - range(c.position, b));
        for (const q of sides) {
          if (key(cell(c.position)) === key(q)) continue;
          const step = move(q, "移動・" + phase, 0.65);
          if (workEligible(step) && ((!outer && !connected) || reachable(q)))
            return { ...step, bank: p, expectedBlock };
        }
      }
    }
    if (distance > 26) unavailable.push("補修用の土の採取先なし");
  };
  return bank;
}

export function sandSearch(
  { s, restricted, c, w, checks, eligible, v, now, indoors }: SupplyContext,
  {
    upkeep,
    local,
    memory,
    blockedBanks,
  }: {
    upkeep: boolean;
    local: boolean;
    memory: Pick<SupplyMemory, "nextShore" | "shores">;
    blockedBanks: { p: Point; dimension: string; until: number }[];
  },
): () => Action | undefined {
  const gatherSand = (): Action | undefined => {
    const base = surfaceBase(s);
    if (!base || !upkeep || local || s.locks.includes("dig")) return;
    const avoid = (p: Point) =>
      restricted(p) || reservedSite(s, c.dimension, p);
    const blocked = (p: Point) =>
      avoid(p) ||
      s.repairs.some(
        (r) => r.dimension === c.dimension && range(r.position, p) < 4,
      ) ||
      blockedBanks.some(
        (b) => b.dimension === c.dimension && range(b.p, p) < 4,
      );
    const reachable = surfaceRoutes(
      w,
      c.position,
      avoid,
      36,
      undefined,
      (n) => n === "sand" || n === "sandstone",
    );
    let visible = 0;
    const edges = sandEdges(w, c.position, base, blocked, () => visible++);
    checks.add(
      "修繕",
      "採砂・見通せる砂 " +
        String(visible) +
        " 件のうち安全な段差 " +
        String(edges.length) +
        " 件",
      !edges.length,
    );
    for (const p of edges) {
      const phase = "窓の補修用に乾いた段差の砂を採取";
      const op = { kind: "dig", position: p } as const;
      if (!eligible({ phase, op })) continue;
      const eye = offset(c.position, 0, v.self.eyeHeight);
      if (
        range(eye, offset(p, 0.5, 0.5, 0.5)) <= 4.5 &&
        w.visibleFloor?.(offset(p))
      )
        return { phase, op, bank: p, expectedBlock: "sand" };
      // Don't aim at the block we're about to remove. Walk to the
      // closest dry neighbour with headroom, even on a short descent.
      const sides = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const;
      const options = sides
        .map(([x, z]) => {
          const q = offset(p, x, 0, z);
          return ["air", "short_grass"].includes(w.block(q) ?? "")
            ? q
            : offset(q);
        })
        .sort((a, b) => range(c.position, a) - range(c.position, b));
      for (const q of options) {
        const step = move(q, "移動・" + phase, 0.65);
        if (
          w.block(q) !== "air" ||
          w.block(offset(q)) !== "air" ||
          range(c.position, offset(q, 0.5, 0, 0.5)) <= 0.65 ||
          !eligible(step) ||
          !reachable(q)
        )
          continue;
        return { ...step, bank: p, expectedBlock: "sand" };
      }
      checks.reject("修繕", "採砂地点への陸路なし");
    }
    // Survey a walkable beach, never issue a dig from terrain alone.
    // Even a failed survey consumes its budget. Keep ordinary provisioning
    // available between visits.
    if (
      now < memory.nextShore ||
      !w.visibleFloor ||
      s.locks.includes("move_to")
    )
      return;

    memory.shores = memory.shores.filter(
      (b) => b.until > now && b.dimension === c.dimension,
    );
    const exit =
      !indoors && !v.self.inWater && s.mode === "auto"
        ? workshopExit(s, w, c)
        : undefined;
    if (exit && (!eligible(exit.step) || avoid(exit.outside))) return;
    const start = exit?.outside ?? c.position;
    const routeRadius = sandRadius + 6;
    let scout: Action | undefined;
    const candidates: Point[] = [];
    let walked = 0,
      beach = 0,
      lips = 0;
    surfaceRoutes(
      w,
      start,
      (p) => range(p, base) > routeRadius || avoid(p),
      sandRadius + 32,
      (q, stand) => {
        walked++;
        const ground = offset(q, 0, -1);
        if (
          w.block(ground) !== "sand" ||
          range(ground, base) > sandRadius ||
          range(ground, base) < 10 ||
          w.block(q) !== "air" ||
          w.block(offset(q, 0, 2)) !== "air" ||
          w.block(offset(q, 0, 3)) !== "air"
        )
          return;
        beach++;
        // A dry, supported step can be much farther on foot than in a
        // straight line. Approach from the connected side of the bank.
        if (!supportedLip(w, ground, blocked)) return;
        lips++;
        if (
          blocked(stand) ||
          w.block(stand) !== "air" ||
          range(stand, start) < 2 ||
          range(stand, start) > sandRadius ||
          memory.shores.some((b) => range(b.p, stand) < 4)
        )
          return;
        candidates.push(stand);
      },
      (n) => n === "sand" || n === "sandstone" || n.endsWith("_stairs"),
      // Keep room for a detour around water even on an open plain.
      // Otherwise the larger disk crowds out reachable nearby banks.
      Math.ceil(Math.PI * routeRadius ** 2),
    )();
    for (const q of candidates) {
      const step = move(q, "ガラス用の砂浜を歩いて確認", 0.8);
      if (!eligible(step)) continue;
      scout = exit?.step ?? { ...step, shore: q };
      break;
    }
    checks.add(
      "修繕",
      "採砂・陸路 " +
        String(walked) +
        " / 砂地 " +
        String(beach) +
        " / 乾いた段差 " +
        String(lips) +
        " / 接近候補 " +
        String(candidates.length),
      !scout,
    );
    // Periodic upkeep first previews a decision and then wakes the
    // executor, which must re-evaluate the same site against fresh data.
    if (!scout) memory.nextShore = now + 15000;
    return scout;
  };
  return gatherSand;
}

export function patchSearch(
  {
    s,
    checks,
    c,
    now,
    stores,
    w,
    restricted,
    v,
    indoors,
    choose,
  }: SupplyContext,
  {
    upkeep,
    free,
    local,
    workEligible,
    bank,
    blockedRepair,
    repairMisses,
  }: {
    upkeep: boolean;
    free: Context["stock"];
    local: boolean;
    workEligible: Eligible;
    bank: FindSoil;
    blockedRepair: { p: Point; dimension: string; until: number } | undefined;
    repairMisses: Map<string, Map<string, number>>;
  },
): () => Action | undefined {
  const patch = () => {
    if (upkeep && s.repairs.length) {
      checks.add("修繕", "自由に使える土 " + String(free.dirt ?? 0) + " 個");
      if (blockedRepair?.dimension === c.dimension && blockedRepair.until > now)
        checks.add(
          "修繕",
          "失敗地点の周囲4ブロックを除外",
          true,
          blockedRepair.until,
        );
      if (!local) stores.refresh(s, w, c, restricted);
      const avoid = (p: Point) =>
        restricted(p) ||
        (blockedRepair?.dimension === c.dimension &&
          blockedRepair.until > now &&
          range(blockedRepair.p, p) < 4);
      const repair = repairStep(
        s,
        w,
        c,
        v,
        stores,
        free,
        avoid,
        workEligible,
        local,
        checks,
        repairMisses,
        !indoors && !v.self.inWater && s.mode === "auto"
          ? () => workshopExit(s, w, c)
          : undefined,
      );
      if (workEligible(repair)) {
        if (
          !local &&
          !s.smelting &&
          "repair" in repair &&
          repair.repair.item === "dirt" &&
          repair.op?.kind === "move_to" &&
          range(c.position, repair.repair.position) > 5 &&
          (free.dirt ?? 0) <
            Math.min(
              12,
              s.repairs.filter(
                (r) => r.dimension === c.dimension && r.item === "dirt",
              ).length,
            )
        ) {
          const more = bank(3.6);
          if (more) return choose(more, "拠点の修繕", "近くの土をまとめて確保");
        }
        return choose(repair, "拠点の修繕", "欠損と足場を照合");
      }
    }
  };
  return patch;
}

// Keep a few actual viewpoints near the workshop, not a map of hidden
// stone. Share this survey with the recipe planner in the same decision.
export function rememberQuarry(
  { s, c, w, now }: SupplyContext,
  memory: SupplyMemory,
) {
  const base = surfaceBase(s);
  if (
    !base ||
    range(c.position, base) > 8 ||
    now < memory.nextQuarryLook ||
    !s.repairs.some(
      (r) => r.dimension === c.dimension && r.item === "stone_bricks",
    )
  )
    return;
  memory.nextQuarryLook = now + 2000;
  const from = cell(c.position);
  const faces = w.exposedStone?.() ?? [];
  memory.quarryViews = memory.quarryViews.filter(
    (q) =>
      q.dimension === c.dimension && q.until > now && key(q.from) !== key(from),
  );
  if (faces.length) {
    memory.quarryViews.unshift({
      from,
      faces,
      dimension: c.dimension,
      until: now + 900000,
    });
    memory.quarryViews.length = Math.min(memory.quarryViews.length, 3);
  }
  return faces;
}

// Use one free interval at a time. Never start a second firing or spend
// reserved materials. Re-evaluate the original receipt before each step.
export function pavingSupply(
  context: SupplyContext,
  free: Context["stock"],
  drop: FindDrop,
  dig: PlanDig,
  eligible: Eligible,
  memory: SupplyMemory,
): Action | undefined {
  const {
    s,
    w,
    c,
    v,
    stores,
    now,
    commit,
    restricted,
    risk,
    threatened,
    indoors,
  } = context;
  const batch = s.smelting;
  if (
    !batch ||
    threatened ||
    indoors ||
    s.firing ||
    s.deferredBatch ||
    s.locks.includes("place") ||
    s.locks.includes("craft") ||
    s.locks.includes("open_window") ||
    restricted(batch.position) ||
    w.block(batch.position) !== "furnace" ||
    !s.repairs.length
  )
    return;
  const left = batch.check - now;
  const furnace = batch.position;
  // Reserve time for harvesting and the return. Bound both legs by the
  // furnace, not the last step, so consecutive searches cannot drift away.
  // One second per block, after reserving time for the interaction.
  // surfaceRoutes walks cardinal edges. A diagonal can be close enough
  // in space and still need more steps than a straight walk.
  const travel = (left - 12000) / 1000;
  const outbound = (p: Point) => travel - range(p, furnace);
  const local = (p: Point) =>
    range(p, furnace) <= 20 &&
    !restricted(p) &&
    !risk(p) &&
    range(c.position, p) < outbound(p);
  if (!local(c.position)) return;
  const stored = stores.stock();
  const total = (item: string) => (free[item] ?? 0) + (stored[item] ?? 0);
  const available = total("stone") + total("cobblestone");
  const bricks = total("stone_bricks");
  const gaps = pavingDemand(s, w, c, (p) => restricted(p) || risk(p));
  if (gaps <= bricks || available >= 4 * Math.ceil((gaps - bricks) / 4)) return;
  const loose = drop(["stone", "cobblestone"], true, (d) => local(d.position));
  if (eligible(loose)) return loose;
  if (s.locks.includes("dig") || s.locks.includes("move_to")) return;
  const pick = [...tool("pickaxe"), "stone_pickaxe", "wooden_pickaxe"].find(
    (n) => free[n],
  );
  if (!pick) return;
  const visible = w.exposedStone?.() ?? [];
  const previous = memory.quarryFaces;
  const seen =
    previous?.dimension === c.dimension &&
    previous.check === batch.check &&
    key(previous.furnace) === key(furnace)
      ? previous.faces
      : [];
  if (commit && visible.length) {
    const faces = new Map([...visible, ...seen].map((p) => [key(p), p]));
    memory.quarryFaces = {
      dimension: c.dimension,
      check: batch.check,
      furnace,
      faces: [...faces.values()].slice(0, 24),
    };
  }
  for (const p of visible) {
    if (
      !local(p) ||
      protectedWall(s, c.dimension, p) ||
      w.block(p) !== "stone" ||
      recessedStone(w, p)
    )
      continue;
    const step = dig(p, "stone", "露出した自然石を採取");
    if (!eligible(step)) continue;
    if (
      step.op?.kind === "move_to" &&
      (!local(step.op.position) ||
        !surfaceRoutes(
          w,
          c.position,
          (q) => restricted(q) || risk(q),
          Math.ceil(outbound(step.op.position)) - 1,
        )(cell(step.op.position)))
    )
      continue;
    if (v.self.equipment.hand?.name !== pick)
      return { phase: "採石の準備", op: equipPick(pick) };
    if (commit && step.op?.kind === "dig") {
      memory.quarryCut = {
        from: cell(c.position),
        face: p,
        dimension: c.dimension,
        held: (free.stone ?? 0) + (free.cobblestone ?? 0),
        furnace,
        check: batch.check,
      };
    }
    return step;
  }
  // Picking up a drop can put the eye against the overhang. Try a nearby
  // viewpoint once, only after both the cut and the pickup.
  // A new survey must still find a reachable face before the next cut.
  const cut = memory.quarryCut;
  if (
    cut?.dimension === c.dimension &&
    cut.furnace &&
    cut.check === batch.check &&
    key(cut.furnace) === key(furnace) &&
    (free.stone ?? 0) + (free.cobblestone ?? 0) > cut.held &&
    w.block(cut.face) === "air" &&
    range(c.position, cut.face) < 4
  ) {
    const blocked = (p: Point) => !local(p) || protectedWall(s, c.dimension, p);
    const stands = seen
      .filter(
        (p) =>
          range(p, cut.face) <= 5 &&
          !blocked(p) &&
          w.block(p) === "stone" &&
          !recessedStone(w, p),
      )
      .flatMap((p) => quarryStands(w, c.position, p, blocked));
    // If the cut and pickup both happened at the lip, returning to
    // the same cell reveals nothing. Step back to survey the cut once.
    const here = cell(c.position);
    const fallback =
      key(cut.from) === key(here)
        ? quarryStands(w, c.position, cut.face, blocked)
        : [cut.from];
    for (const from of [...stands, ...fallback]) {
      if (key(here) === key(from) || blocked(from)) continue;
      const step = move(from, "採取後に岩肌を見直す", 0.35);
      if (
        step.op?.kind === "move_to" &&
        local(step.op.position) &&
        eligible(step) &&
        surfaceRoutes(
          w,
          c.position,
          (q) => restricted(q) || risk(q),
          Math.min(6, Math.ceil(outbound(step.op.position)) - 1),
        )(from)
      ) {
        if (commit) delete memory.quarryCut;
        return step;
      }
    }
  }
  // A visible but recessed face cannot be harvested. A look from
  // the edge can reveal another side without committing to a cut.
  const scout = inspectQuarry(
    context,
    memory,
    visible.filter(local),
    free,
    eligible,
    (p) => (local(p) ? Math.ceil(outbound(p)) - 1 : 0),
  );
  if (scout) return scout;
  // Revisit the vantage once. A later decision must see the face again
  // before it may dig. Budget the detour as well as the return to the kiln.
  for (const { from, faces, dimension, until } of memory.quarryViews) {
    if (
      dimension !== c.dimension ||
      now >= until ||
      range(from, furnace) > 8 ||
      key(from) === key(cell(c.position)) ||
      !local(from)
    )
      continue;
    const step = move(from, "採石場が見えた場所で再確認", 0.45);
    if (step.op?.kind !== "move_to" || !eligible(step)) continue;
    const view = step.op.position;
    if (
      !faces.some(
        (p) =>
          local(p) &&
          w.block(p) === "stone" &&
          !protectedWall(s, c.dimension, p) &&
          !visible.some((q) => key(q) === key(p)) &&
          range(c.position, view) + range(view, p) < outbound(p),
      )
    )
      continue;
    if (
      !surfaceRoutes(w, c.position, (q) => restricted(q) || risk(q), 12)(from)
    )
      continue;
    if (commit) memory.quarryViews = [];
    return step;
  }
}

// The two jobs share cobblestone. Count unique, buildable gaps in whole
// recipe batches, crediting finished stock before stone already fired.
function shortOfMasonry(
  { s, w, c, restricted, risk }: SupplyContext,
  total: TotalStock,
) {
  const blocked = (p: Point) =>
    range(c.position, p) > 48 || restricted(p) || risk(p);
  const walls = new Set<string>();
  for (const r of s.repairs) {
    if (
      r.item !== "cobblestone_wall" ||
      blocked(r.position) ||
      !canPatch(s, w, c, r)
    )
      continue;
    walls.add(key(r.position));
  }
  const bricks = pavingDemand(s, w, c, blocked) - total("stone_bricks");
  const wall = walls.size - total("cobblestone_wall");
  if (bricks <= 0 || wall <= 0) return false;
  const firing = 4 * Math.ceil(bricks / 4) - total("stone");
  return firing > 0 && total("cobblestone") < firing + 6 * Math.ceil(wall / 6);
}

function inspectQuarry(
  context: SupplyContext,
  memory: SupplyMemory,
  faces: readonly Point[],
  free: Context["stock"],
  eligible: Eligible,
  steps?: (p: Point) => number,
) {
  const { s, w, c, now, commit, restricted, risk } = context;
  if (
    context.threatened ||
    context.indoors ||
    s.deferredBatch ||
    s.firing ||
    s.locks.some((op) =>
      ["dig", "craft", "open_window", "move_to"].includes(op),
    ) ||
    ![...tool("pickaxe"), "stone_pickaxe", "wooden_pickaxe"].some(
      (name) => free[name],
    )
  )
    return;
  const blocked = (p: Point) =>
    restricted(p) || risk(p) || protectedWall(s, c.dimension, p);
  const avoid = (q: Point) => restricted(q) || risk(q);
  const cut = memory.quarryCut;
  if (
    !steps &&
    !faces.length &&
    cut?.dimension === c.dimension &&
    !cut.furnace &&
    cut.check > now &&
    (free.stone ?? 0) + (free.cobblestone ?? 0) > cut.held &&
    range(c.position, cut.face) < 4 &&
    w.block(cut.face) === "air" &&
    !blocked(cut.face) &&
    ["grass_block", "dirt"].includes(w.block(offset(cut.face)) ?? "")
  ) {
    const here = cell(c.position);
    for (const p of quarryStands(w, c.position, cut.face, blocked)) {
      if (key(here) === key(p)) continue;
      const step = move(p, "採取後に岩肌を見直す", 0.35);
      if (!eligible(step) || !surfaceRoutes(w, c.position, avoid, 6)(p))
        continue;
      if (commit) delete memory.quarryCut;
      return step;
    }
  }
  const previews = faces
    .filter((p) => !blocked(p) && w.block(p) === "stone" && recessedStone(w, p))
    .flatMap((p) => quarryCorners(w, p, c.position, blocked))
    .sort((a, b) => range(a, c.position) - range(b, c.position));
  // An empty survey is meaningful only at the side we just chose.
  // Give it one more corner, never a chain of blind moves.
  const side =
    !steps &&
    !faces.length &&
    memory.quarryScouts.findLast(
      (q) =>
        q.from &&
        q.dimension === c.dimension &&
        q.until > now &&
        range(q.position, cell(c.position)) === 0,
    );
  if (side && side.from)
    previews.push(...quarryBeyond(w, side.position, side.from, blocked));
  if (!previews.length) return;
  const route = steps ? undefined : surfaceRoutes(w, c.position, avoid, 40);
  for (const p of previews) {
    if (
      range(p, c.position) < 1.5 ||
      memory.quarryScouts.some(
        (q) =>
          q.until > now &&
          q.dimension === c.dimension &&
          range(p, q.position) < 4,
      )
    )
      continue;
    const step = move(p, "採石場の側面で露出を再確認", 0.55);
    if (!eligible(step) || step.op?.kind !== "move_to") continue;
    const limit = steps?.(step.op.position) ?? 40;
    if (
      limit <= 0 ||
      !(route ?? surfaceRoutes(w, c.position, avoid, Math.min(40, limit)))(p)
    )
      continue;
    if (commit) {
      memory.quarryScouts = memory.quarryScouts.filter((q) => q.until > now);
      if (side) delete side.from;
      memory.quarryScouts.push({
        ...(!side && !steps ? { from: cell(c.position) } : {}),
        position: p,
        dimension: c.dimension,
        until: now + 120000,
      });
    }
    return step;
  }
}

export function repairSearch(
  context: SupplyContext,
  {
    memory,
    faces,
    upkeep,
    free,
    atShore,
    total,
    choices,
    materials,
    workEligible,
    bank,
    unavailable,
  }: {
    memory: SupplyMemory;
    faces: () => Point[];
    upkeep: boolean;
    free: Context["stock"];
    atShore: boolean;
    total: TotalStock;
    choices: Context["stock"];
    materials: FindMaterial;
    workEligible: Eligible;
    bank: FindSoil;
    unavailable: string[];
  },
): () => Action | undefined {
  const { s, c, restricted, w, choose } = context;
  const prepareRepair = () => {
    if (
      upkeep &&
      !s.smelting &&
      s.repairs.length &&
      !s.locks.includes("place")
    ) {
      const planned = new Set<string>();
      const base = surfaceBase(s);
      for (const r of s.repairs) {
        if (
          planned.has(r.item) ||
          free[r.item] ||
          // A glass trip may end beyond the normal repair radius. Only
          // resume the job here after reaching the bank and acquiring sand.
          (range(c.position, r.position) > 48 &&
            !(r.item === "glass" && free.sand && atShore)) ||
          restricted(r.position) ||
          !canPatch(s, w, c, r)
        )
          continue;
        planned.add(r.item);
        // Batch only missing, supported cells. Do not wait for more
        // material, spend reserved stock or multiply a crafted recipe.
        let count = 1;
        const ore = furnaceInputs[r.item];
        if (ore && ["stone", "smooth_stone", "glass"].includes(r.item)) {
          const fuel = Math.max(
            total("coal") || total("charcoal") ? 8 : 0,
            ...Object.keys(choices)
              .filter((k) => k.endsWith("_planks"))
              .map((k) => Math.floor(total(k) * 1.5)),
          );
          const limit = Math.min(8, total(ore), fuel);
          if (limit > 1) {
            const cells = new Set([key(r.position)]);
            for (const other of s.repairs) {
              if (
                other.item === r.item &&
                range(c.position, other.position) <= 48 &&
                !restricted(other.position) &&
                canPatch(s, w, c, other)
              )
                cells.add(key(other.position));
              if (cells.size >= limit) break;
            }
            count = cells.size;
          }
        }
        const found = materials(r.item, count, [], r.item);
        if (workEligible(found)) {
          // Only delay a trip to process the first batch for an immediate
          // cut. Never walk to another quarry or postpone a local craft.
          if (
            found.op?.kind === "move_to" &&
            ((r.item === "stone_bricks" &&
              "input" in found &&
              found.input.ore === "cobblestone") ||
              (r.item === "cobblestone_wall" &&
                w.block(cell(found.op.position)) === "crafting_table")) &&
            !context.threatened &&
            !s.deferredBatch &&
            !s.firing &&
            !s.locks.includes("dig") &&
            !s.locks.includes("craft") &&
            !s.locks.includes("open_window") &&
            shortOfMasonry(context, total)
          ) {
            const cut = materials("cobblestone", 1);
            if (
              workEligible(cut) &&
              cut.op?.kind === "dig" &&
              cut.expectedBlock === "stone" &&
              !context.risk(cut.op.position) &&
              !protectedWall(s, c.dimension, cut.op.position)
            )
              return choose(cut, "拠点の修繕", "舗装と塀の丸石をまとめて確保");
          }
          if (
            context.commit &&
            found.op?.kind === "dig" &&
            found.expectedBlock === "stone" &&
            (r.item === "stone_bricks" || r.item === "cobblestone_wall")
          ) {
            memory.quarryCut = {
              from: cell(c.position),
              face: found.op.position,
              dimension: c.dimension,
              held: (free.stone ?? 0) + (free.cobblestone ?? 0),
              check: context.now + 30000,
            };
          }
          return choose(found, "拠点の修繕", "資材を用意");
        }
        if (
          ((r.item === "cobblestone_wall" && total("cobblestone") < 6) ||
            (r.item === "stone_bricks" &&
              total("stone") + total("cobblestone") < 4)) &&
          !total(r.item)
        ) {
          const inspect = inspectQuarry(
            context,
            memory,
            faces(),
            free,
            workEligible,
          );
          if (inspect)
            return choose(inspect, "拠点の修繕", "採石場の側面を調査");
        }
        if (r.item !== "dirt" || !base || s.locks.includes("dig")) continue;
        const step = bank(40);
        if (step) return choose(step, "拠点の修繕", "土を用意");
      }
      if (!planned.size)
        unavailable.push("補修箇所の足場・経路・手持ちを再確認");
    }
  };
  return prepareRepair;
}
