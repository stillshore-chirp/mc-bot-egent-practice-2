import { oreTier } from "../minecraft/ore.js";
import { key, type Point } from "../minecraft/survey.js";
import { supportsPlayer } from "./escape.js";
import { cell } from "./gallery.js";
import { type Context, type Step } from "./planning.js";
import type { Action } from "./provision-action.js";
import type { FindDrop } from "./provision-context.js";
import {
  equipPick,
  harvestPicks,
  minerals,
  protectedWall,
  type OreOutcome,
  type SupplyContext,
} from "./provision-context.js";
import { range } from "./provision-policy.js";
import type { leavingContestedLoss } from "./recovery.js";

// Local line-of-sight check, not permission to travel to a remembered block.
export const oreRecheckRange = 6;

export function visibleMinerals(
  {
    checks,
    s,
    c,
    v,
    commit,
    now,
    eligible,
    choose,
    restricted,
    w,
  }: SupplyContext,
  {
    breakingOff,
    canCarryIron,
    sow,
    free,
    tight,
    drop,
    isIron,
    fitsOre,
    oreStep,
    deferredOres,
    oreArrival,
  }: {
    breakingOff: ReturnType<typeof leavingContestedLoss>;
    canCarryIron: boolean;
    sow: Action | undefined;
    free: Context["stock"];
    tight: boolean;
    drop: FindDrop;
    isIron: (name: string) => boolean;
    fitsOre: (name: string) => boolean;
    oreStep: (
      p: Point,
      name: string,
      phase: string,
      sight: "camera",
    ) => Action | undefined;
    deferredOres: Map<
      string,
      { p: Point; name: string; dimension: string; until: number }
    >;
    oreArrival:
      | { target: Point; until: number; dimension: string; recheck?: string }
      | undefined;
  },
): Action | undefined {
  // Use current line of sight before spending another cut on plain rock.
  if (breakingOff) checks.orePass = "retreat";
  else if (!canCarryIron) checks.orePass = "capacity";
  else if (s.smelting) checks.orePass = "smelting";
  else if (sow || (s.replant && !free.wheat_seeds)) checks.orePass = "replant";
  // A repair at another site must not suppress the current mining face.
  else if (
    s.repairs.some(
      (r) => r.dimension === c.dimension && range(c.position, r.position) <= 6,
    )
  )
    checks.orePass = "repair";
  else if (v.self.inWater) checks.orePass = "water";
  else {
    checks.orePass = "evaluated";
    // Hold only witnessed blocks. A later visit can trigger one camera
    // turn in reach, never a trip or a dig from remembered coordinates.
    const remember = (name: string, p: Point) => {
      if (!commit || range(c.position, p) > 6) return;
      const id = c.dimension + "/" + key(p);
      deferredOres.delete(id);
      deferredOres.set(id, {
        name,
        p,
        dimension: c.dimension,
        until: now + 30 * 60_000,
      });
      if (deferredOres.size > 24) {
        const oldest = deferredOres.keys().next();
        if (!oldest.done) deferredOres.delete(oldest.value);
      }
    };
    const loose =
      (tight ? drop(["raw_iron"], true) : undefined) ?? drop(minerals, true);
    if (eligible(loose)) {
      checks.orePass = "pickup";
      for (const b of v.perception.blocks)
        if (b.position.dimension === c.dimension && oreTier(b.name) > 0)
          remember(b.name, b.position);
      return choose(loose, "露出鉱物", "鉱物を回収");
    }
    const hand = v.self.equipment.hand;
    const visible = tight
      ? v.perception.blocks
          .filter((b) => oreTier(b.name) > 0)
          .sort((a, b) => Number(isIron(b.name)) - Number(isIron(a.name)))
      : v.perception.blocks;
    for (const b of visible) {
      const tier = oreTier(b.name);
      if (!tier || b.position.dimension !== c.dimension) continue;
      if (!fitsOre(b.name)) {
        checks.count(b.name, "capacity");
        continue;
      }
      const { x, y, z } = b.position,
        p = { x, y, z };
      const op = { kind: "dig", position: p } as const,
        phase = "露出鉱物を採掘";
      // Collect what is in reach without adding a detour before repairs.
      let reject: OreOutcome | undefined;
      if (s.repairs.length && range(c.position, p) > 4) reject = "repair";
      else if (restricted(p) || protectedWall(s, c.dimension, p))
        reject = "protected";
      else if (w.block(p) !== b.name) reject = "changed";
      else if (supportsPlayer(w, c, s, p)) reject = "support";
      else if (!eligible({ op, phase })) reject = "ineligible";
      if (reject) {
        checks.count(b.name, reject);
        continue;
      }
      const usable = (name: string) =>
        free[name] && (harvestPicks[name] ?? 0) >= tier;
      const ready = hand && usable(hand.name) && hand.durability !== 0;
      const pick = ready
        ? hand.name
        : Object.keys(harvestPicks).find(
            (name) =>
              usable(name) &&
              v.self.inventory.some(
                (i) => i.name === name && i.durability !== 0,
              ),
          );
      if (!pick) {
        remember(b.name, p);
        checks.count(b.name, "tool");
        continue;
      }
      const action = ready
        ? oreStep(p, b.name, phase, "camera")
        : { op: equipPick(pick), phase: "露出鉱物の採掘準備" };
      if (eligible(action)) {
        checks.count(b.name, "selected");
        return choose(action, "露出鉱物", phase);
      }
      checks.count(b.name, "approach");
    }
    // Pathfinding can turn the camera away from the vein. A prior
    // sighting only authorizes a look, never a dig.
    const arrival = oreArrival;
    if (
      arrival?.recheck &&
      fitsOre(arrival.recheck) &&
      arrival.dimension === c.dimension &&
      now < arrival.until &&
      range(c.position, arrival.target) <= oreRecheckRange
    ) {
      const p = cell(arrival.target);
      if (
        !restricted(p) &&
        !protectedWall(s, c.dimension, p) &&
        !supportsPlayer(w, c, s, p) &&
        w.block(p) === arrival.recheck &&
        !v.perception.blocks.some(
          (b) =>
            b.position.dimension === c.dimension && key(b.position) === key(p),
        )
      ) {
        const look: Step = {
          phase: "接近した鉱物を再確認",
          op: { kind: "look", target: { ...arrival.target, y: p.y + 0.5 } },
        };
        if (eligible(look))
          return choose(look, "露出鉱物", "接近後の視線を戻す");
      }
    }
    for (const [id, entry] of deferredOres) {
      const { p, name } = entry;
      if (now >= entry.until) {
        if (commit) deferredOres.delete(id);
        continue;
      }
      if (
        !fitsOre(name) ||
        entry.dimension !== c.dimension ||
        range(c.position, p) > 4
      )
        continue;
      if (w.block(p) !== name) {
        if (commit) deferredOres.delete(id);
        continue;
      }
      if (
        !v.self.inventory.some(
          (i) =>
            free[i.name] &&
            i.durability !== 0 &&
            (harvestPicks[i.name] ?? 0) >= oreTier(name),
        ) ||
        restricted(p) ||
        protectedWall(s, c.dimension, p) ||
        supportsPlayer(w, c, s, p) ||
        v.perception.blocks.some(
          (b) =>
            b.position.dimension === c.dimension && key(b.position) === key(p),
        )
      )
        continue;
      const look: Step = {
        phase: "見送った鉱物を再確認",
        op: {
          kind: "look",
          target: { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 },
        },
      };
      if (eligible(look)) {
        if (commit) deferredOres.delete(id);
        return choose(look, "露出鉱物", "回収後に視線を戻す");
      }
    }
  }
}
