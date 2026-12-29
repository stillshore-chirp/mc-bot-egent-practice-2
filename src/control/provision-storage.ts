import { key, type Point } from "../minecraft/survey.js";
import { cell } from "./gallery.js";
import { type RoomState } from "./model.js";
import { move, type Context } from "./planning.js";
import type { Prospect } from "./prospect.js";
import { climbBack, type Walk } from "./prospect.js";
import type { Action } from "./provision-action.js";
import type { SupplyMemory } from "./provision-context.js";
import { protectedWall, type SupplyContext } from "./provision-context.js";
import { range } from "./provision-policy.js";
import {
  candidate,
  inspectRelay,
  lightBehind,
  relayLanding,
  relayStep,
} from "./relay.js";
import { fitsCargo, passingCargo, storageReach, type Trip } from "./storage.js";

export function unloadCargo(
  { front, s, c, v, choose }: SupplyContext,
  {
    tight,
    free,
    miningJob,
    used,
    needMeal,
    prepareSlots,
    memory,
  }: {
    tight: boolean;
    free: Context["stock"];
    miningJob: RoomState["jobs"][number] | undefined;
    used: number;
    needMeal: boolean;
    prepareSlots: (
      slots: number,
      cargo?: ReturnType<typeof passingCargo>,
    ) => Trip | undefined;
    memory: Pick<SupplyMemory, "trunk" | "interruptedTree">;
  },
): Action | undefined {
  // Use a known box in reach. Keep the existing pressure threshold for
  // equipment and only move cargo that frees a slot at normal pressure.
  const nearbyCargo =
    tight && !front
      ? passingCargo(s, c, free, v, !!(memory.trunk ?? memory.interruptedTree))
      : [];
  if (
    !miningJob &&
    (used >= 35 || nearbyCargo.length) &&
    !needMeal &&
    !s.replant &&
    !s.smelting &&
    !v.self.inWater &&
    s.storageMemory?.some(
      (m) =>
        m.dimension === c.dimension &&
        ((used >= 35 && (m.space.bow ?? 0) > 0) ||
          nearbyCargo.some((r) => fitsCargo(m.space, r))) &&
        (range(c.position, m.position) <= storageReach ||
          (m.mate && range(c.position, m.mate) <= storageReach)),
    )
  ) {
    const space = prepareSlots(used - 32, nearbyCargo);
    if (space)
      return choose(
        space,
        "収納",
        space.passingStore ? space.phase : "近くの収納に余分な装備を預ける",
      );
  }
}

export function expeditionStorage(
  {
    s,
    c,
    choose,
    restricted,
    w,
    distantBase,
    eligible,
    stores,
    v,
    checks,
  }: SupplyContext,
  {
    underground,
    crowded,
    shelter,
    tight,
    scheduled,
    unloading,
    exp,
    workshopReturn,
    free,
    usable,
    prospecting,
  }: {
    underground: boolean;
    crowded: boolean;
    shelter: RoomState["relay"];
    tight: boolean;
    scheduled: RoomState["relay"];
    unloading: boolean;
    exp: RoomState["experience"];
    workshopReturn: () => (Walk & Action) | undefined;
    free: Context["stock"];
    usable: number;
    prospecting: Prospect;
  },
): Action | undefined {
  if (
    underground &&
    distantBase &&
    (!prospecting.returningToBase || (crowded && shelter)) &&
    !s.smelting &&
    !s.replant &&
    (crowded || !tight)
  ) {
    const via =
      scheduled && key(cell(c.position)) === key(scheduled.entry) && exp?.depart
        ? scheduled
        : undefined;
    // The current stair may bypass the original entrance entirely.
    // Recheck the workshop before a distant surface inventory inspection.
    if (crowded && scheduled && shelter) {
      const stay = workshopReturn();
      if (stay) return choose(stay, "地下中継拠点", "採掘用の空きを確保");
    }
    const stationed =
      shelter?.stay && shelter.stay.depart === exp?.depart && shelter;
    const site =
      via ??
      candidate(s, c) ??
      (stationed && range(cell(c.position), stationed.work) <= 1
        ? stationed
        : undefined);
    if (site) {
      const reject = (q: Point) =>
        restricted(q) || protectedWall(s, c.dimension, q);
      let reason = "";
      const safe = () => {
        reason = "";
        if (site === stationed && !via) {
          const current = w.context();
          const stand = relayLanding(
            s,
            w,
            current,
            site,
            reject,
            unloading ? "unload" : "shelter",
          );
          return !!stand && key(cell(current.position)) === key(stand);
        }
        return inspectRelay(
          s,
          w,
          w.context(),
          site,
          (p) => !!climbBack(w, p, distantBase, reject),
          reject,
          (issue) => {
            reason = issue;
          },
          !!via,
        );
      };
      if (safe()) {
        if (!via && reason === "作業床の光量不足") {
          const lamp = lightBehind(w, site, free);
          if (eligible(lamp)) {
            const guard = () =>
              safe() &&
              reason === "作業床の光量不足" &&
              !!lightBehind(w, site, free);
            return choose(
              { ...lamp, relay: site, relayGuard: guard },
              "地下中継拠点",
              "作業床の照明を補う",
            );
          }
        }
        if (via) {
          const step = move(site.work, "地下作業場へ補給に寄る", 0.45);
          if (eligible(step))
            return choose(
              { ...step, relay: via, relayGuard: safe },
              "地下中継拠点",
              "通路と作業位置を再確認",
            );
        } else {
          stores.refresh(s, w, c, restricted);
          const space = crowded
            ? stores.recentSpace(site.chest, c.dimension)
            : undefined;
          const task = relayStep(
            w,
            c,
            site,
            free,
            v.self.equipment.hand?.name,
            crowded && !space
              ? undefined
              : stores.cacheAt(site.chest, c.dimension),
            usable,
            space,
          );
          if (eligible(task) && (!task.deposit || tight))
            return choose(
              { ...task, relayGuard: safe },
              "地下中継拠点",
              "掘進前の設備・備蓄確認",
            );
          if (site.returning && site.detour === exp?.depart) {
            const back = move(site.entry, "補給を終えて探索の分岐へ戻る", 0.45);
            if (eligible(back))
              return choose(
                { ...back, relay: site, relayGuard: safe },
                "地下中継拠点",
                "探索の再開",
              );
          }
        }
      } else checks.reject("探索", "地下作業場を保留・" + reason);
    }
  }
}
