import { oreTier } from "../minecraft/ore.js";
import { type Point } from "../minecraft/survey.js";
import { supportsPlayer } from "./escape.js";
import { cell, nearbyTip } from "./gallery.js";
import { treadOverlap } from "./grass-descent.js";
import { type RoomState } from "./model.js";
import { address, passageKey } from "./outcomes.js";
import { move, type Context } from "./planning.js";
import {
  Prospect,
  canWorkAtDepth,
  ironLandings,
  nearbyWorkface,
  nearbyGallery,
  type Walk,
} from "./prospect.js";
import type { Action } from "./provision-action.js";
import {
  canBridge,
  equipPick,
  protectedWall,
  stairPick,
  type SupplyContext,
} from "./provision-context.js";
import { tool } from "./provision-needs.js";
import { matchingWorkMiss } from "./provision-policy.js";
import { surfaceBase } from "./relay.js";

export function probePlanner(
  { v, c, w, restricted, s, checks, now, commit, distantBase }: SupplyContext,
  {
    free,
    exp,
    prospecting,
  }: {
    free: Context["stock"];
    exp: RoomState["experience"];
    prospecting: Prospect;
  },
) {
  const planProbe = () => {
    const hand = v.self.equipment.hand;
    const minimumDurability = 1;
    const pick = ["stone_pickaxe", ...tool("pickaxe")].find(
      (n) =>
        free[n] &&
        [hand, ...v.self.inventory].some(
          (i) => i?.name === n && (i.durability ?? 0) >= minimumDurability,
        ),
    );
    const readyPick =
      hand?.name === pick && (hand?.durability ?? 0) >= minimumDurability;
    const probe = pick
      ? { pick, dimension: c.dimension, minimumDurability }
      : undefined;
    // After reconnecting only the saved walk survives. Reuse its heading
    // at the exact last step, then let branchStep recheck the live terrain.
    const path = exp?.passage;
    const here = cell(c.position);
    let site = prospecting;
    let trip = exp;
    if (
      pick &&
      checks.reserveShortfall &&
      distantBase &&
      exp &&
      !prospecting.undergroundWork &&
      !prospecting.returningToBase &&
      exp.dimension === c.dimension &&
      exp.until <= now &&
      path?.walked &&
      path.walkedTo &&
      !path.refill?.length &&
      path.at <= now &&
      path.at >= (exp.depart ?? 0) &&
      Math.abs(path.dx) + Math.abs(path.dz) === 1 &&
      here.y === path.origin.y &&
      here.x === path.origin.x + path.walkedTo * path.dx &&
      here.z === path.origin.z + path.walkedTo * path.dz &&
      !exp.dryPassages?.some((d) => d.retry > now && d.key === passageKey(path))
    ) {
      site = commit ? prospecting : new Prospect();
      trip = commit ? exp : { ...exp };
      if (!trip.depart) {
        trip.depart = path.at;
        trip.checked = trip.probes;
        trip.descended = true;
      }
      site.resumeLevel(c, distantBase);
      site.rememberBranch(
        { origin: path.origin, dx: path.dx, dz: path.dz },
        true,
      );
    }
    const branch =
      pick &&
      trip &&
      site.branchStep(
        w,
        c,
        (p) => restricted(p) || protectedWall(s, c.dimension, p),
        trip,
        checks,
        (free.torch ?? 0) > 0 && !s.locks.includes("place"),
        canBridge(s, free),
      );
    return { pick, readyPick, probe, branch };
  };
  return planProbe;
}

export function exploreRock(
  {
    front,
    distantBase,
    c,
    now,
    restricted,
    s,
    eligible,
    checks,
    w,
    threatened,
    v,
  }: SupplyContext,
  {
    ore,
    canProbe,
    continuation,
    planProbe,
    atWork,
    resumeFromCamp,
    exp,
    iron,
    onLevel,
    remainingIron,
    canTransfer,
    weakened,
    fitsOre,
    free,
    failures,
    prospecting,
  }: {
    ore: Point | undefined;
    canProbe: boolean | undefined;
    continuation: ReturnType<ReturnType<typeof probePlanner>> | undefined;
    planProbe: ReturnType<typeof probePlanner>;
    atWork: boolean | undefined;
    resumeFromCamp: boolean | undefined;
    exp: RoomState["experience"];
    iron: (a: Action, ...via: string[]) => Action;
    onLevel: boolean | 0 | undefined;
    remainingIron: number;
    canTransfer: boolean;
    weakened: boolean;
    fitsOre: (name: string) => boolean;
    free: Context["stock"];
    failures: ReadonlyMap<string, number>;
    prospecting: Prospect;
  },
): Action | undefined {
  // A visible ore or an available batch always wins. Sample only at
  // an actual marked stop. One cut only needs one remaining use.
  if (!ore && canProbe) {
    const { pick, readyPick, probe, branch } = continuation ?? planProbe();
    if (((atWork && front) || resumeFromCamp) && exp && distantBase && probe) {
      // A usable refill leg already won above. An unreachable or
      // stale leg must not veto every other confirmed landing.
      for (const p of ironLandings(c, distantBase, exp, now)) {
        if (restricted(p) || protectedWall(s, c.dimension, p)) continue;
        const resume: Walk = {
          ...move(p, "前線から既知の採鉄高度へ復帰", 0.45),
          survey: p,
          returning: false,
          gallery: true,
          alternativeLanding: true,
          resumeFace: true,
          restartFrom: distantBase,
        };
        if (eligible(resume)) return iron(resume, "歩行済みの坑道を再開");
      }
    }
    if (branch && probe) {
      const step: Action =
        branch.kind === "inspect"
          ? {
              ...move(
                branch.p,
                "鉄の探索・見えている岩壁の前で足場を再確認",
                0.45,
              ),
              survey: branch.p,
              returning: false,
              inspectFace: true,
              alternativeLanding: true,
              stairSteps: branch.steps,
            }
          : branch.kind === "dig"
            ? !readyPick
              ? {
                  phase: "水平掘進の準備",
                  probe,
                  op: equipPick(probe.pick),
                }
              : {
                  phase:
                    "lateral" in branch
                      ? "水平坑道の側壁を試掘"
                      : branch.rock === "torch"
                        ? "坑道の床を補うため松明を外す"
                        : branch.rock === "cobblestone"
                          ? "頭上の丸石を取り除く"
                          : "鉄の探索・通路を確保しながら岩壁を試掘",
                  branch: branch.branch,
                  probe,
                  expectedBlock: branch.rock,
                  op: { kind: "dig", position: branch.p },
                }
            : branch.kind === "walk" || branch.kind === "bridge"
              ? {
                  ...move(
                    branch.p,
                    branch.kind === "bridge"
                      ? "水平坑道の床を補い前進"
                      : "水平坑道の新しい面へ前進",
                    0.6,
                  ),
                  branch: branch.branch,
                }
              : {
                  phase: "水平坑道の退路を照らす",
                  op: {
                    kind: "place",
                    position: branch.p,
                    item: "torch",
                    face: "up",
                  },
                  branch: branch.branch,
                };
      if (
        branch.kind === "light" &&
        step.op &&
        failures.has(JSON.stringify(step.op))
      ) {
        const walk = {
          ...move(branch.p, "照明の設置を見送り坑道を前進", 0.6),
          branch: branch.branch,
        };
        if (eligible(walk))
          return iron(walk, "設置に失敗した足場で移動を再確認");
      }
      if (eligible(step)) {
        if (branch.kind === "walk") checks.add("照明", branch.evidence);
        if (branch.kind === "inspect")
          return iron(step, "既設階段の別の岩面を確認");
        checks.add("掘進", "水平坑道の岩面と足場を調査");
        return iron(step, "水平に試掘");
      }
    }
    if (onLevel && exp && distantBase && probe) {
      const tip = nearbyTip(
        w,
        c,
        exp,
        (q) => restricted(q) || protectedWall(s, c.dimension, q),
      );
      if (
        tip &&
        canWorkAtDepth(distantBase, tip.y, true) &&
        !exp.sites.some(
          (site) => site.key === address("gallery", tip) && site.retry > now,
        )
      ) {
        const rejoin: Walk = {
          ...move(tip, "鉱物回収後に直前の掘進位置へ戻る", 0.45),
          survey: tip,
          returning: false,
          gallery: true,
          resumeFace: true,
          restartFrom: distantBase,
        };
        if (eligible(rejoin)) return iron(rejoin, "掘進位置を復元");
      }
      const direct = front && move(front.work, "", 0.45).op;
      // A confirmed intermediate move permits one more direct attempt.
      // Check for local work first, while the failed destination is known.
      const miss = direct && matchingWorkMiss(s, w, c, direct);
      const p = nearbyWorkface(
        w,
        c,
        exp,
        (q) => restricted(q) || protectedWall(s, c.dimension, q),
        now,
        distantBase,
        !!miss &&
          now - miss.at < 1800000 &&
          !threatened &&
          !weakened &&
          !v.self.inWater &&
          canBridge(s, free),
      );
      if (p) {
        const reposition: Walk = {
          ...move(p, "同じ採鉄高度の岩面へ移る", 0.45),
          survey: p,
          returning: false,
          gallery: true,
          resumeFace: true,
          restartFrom: distantBase,
        };
        if (eligible(reposition))
          return iron(reposition, "現在の坑道で掘進を継続");
      }
    }
    const home = surfaceBase(s);
    if (exp?.alarm && home && home.y - c.position.y >= 14)
      checks.reject(
        "掘進",
        !pick
          ? "耐久のある採掘具なし"
          : !branch
            ? "足場・退路・岩面または出発条件を満たさず"
            : "掘進操作または照明の余裕なし",
      );
    const sample =
      pick &&
      !exp?.alarm &&
      prospecting.sampleWall(
        w,
        c,
        (p) => restricted(p) || protectedWall(s, c.dimension, p),
        checks,
      );
    if (sample && probe) {
      const ready: Action = {
        phase: "鉄の探索・見えている岩壁を試掘",
        probe,
        expectedBlock: sample.rock,
        op: { kind: "dig", position: sample.position },
      };
      const step: Action = readyPick
        ? ready
        : {
            phase: "試掘の準備",
            probe,
            op: equipPick(probe.pick),
          };
      if (eligible(ready) && eligible(step))
        return iron(step, "新しい岩肌を観測");
    }
    if (onLevel && canTransfer && !branch && exp && distantBase && probe) {
      const p = nearbyGallery(
        w,
        c,
        exp,
        (q) => restricted(q) || protectedWall(s, c.dimension, q),
        now,
      );
      if (p) {
        const walk: Walk = {
          ...move(p, "前線を経由せず同じ高さの既知の坑道へ移る", 0.45),
          survey: p,
          returning: false,
          gallery: true,
          resumeFace: true,
          restartFrom: distantBase,
        };
        if (eligible(walk)) return iron(walk, "別の坑道で岩面を再確認");
      }
    }
    if (
      probe &&
      remainingIron &&
      !exp?.galleries?.length &&
      !front &&
      !threatened &&
      !weakened
    ) {
      const cut = prospecting.grassStep(
        w,
        c,
        (p) => restricted(p) || protectedWall(s, c.dimension, p),
      );
      const hand = v.self.equipment.hand;
      const stairTool =
        cut?.kind === "dig" && oreTier(cut.rock)
          ? fitsOre(cut.rock) &&
            !supportsPlayer(w, c, s, cut.p, treadOverlap) &&
            stairPick(
              cut.rock,
              probe.pick,
              hand?.name,
              (name) =>
                !!free[name] &&
                [hand, ...v.self.inventory].some(
                  (i) =>
                    i?.name === name &&
                    (i.durability ?? 0) >= probe.minimumDurability,
                ),
            )
          : probe.pick;
      if (cut && stairTool) {
        const openingProbe = { ...probe, pick: stairTool };
        const step: Action =
          cut.kind === "walk"
            ? {
                ...move(
                  cut.p,
                  cut.rejoin
                    ? "拾得前の段に戻り試掘を再開"
                    : "新しい坑道の階段を下りる",
                  0.45,
                ),
                opening: cut.axis,
              }
            : hand?.name !== stairTool ||
                (hand.durability ?? 0) < probe.minimumDurability
              ? {
                  probe: openingProbe,
                  phase: "坑道の開設準備",
                  op: equipPick(stairTool),
                }
              : {
                  probe: openingProbe,
                  opening: cut.axis,
                  phase: "地表から階段状に試掘",
                  expectedBlock: cut.rock,
                  op: { kind: "dig", position: cut.p },
                };
        if (eligible(step)) return iron(step, "露頭のない地表から掘り下げる");
      }
    }
  }
}
