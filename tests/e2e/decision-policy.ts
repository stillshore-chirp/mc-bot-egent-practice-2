import { setTimeout as delay } from "node:timers/promises";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { PlayerBodyObservation as View } from "../../src/minecraft/player-body-observation.js";
import type { CompanionDecision } from "../../src/player/agent.js";
import {
  shouldInterruptWork,
  escapeRoute,
  visibleThreats,
} from "../../src/player/field-defense.js";

// A test-only decision port, confined to the empty arena and a single
// authenticated request. There is no model access to the Body or to RCON.
export type Policy = "A" | "B" | "C" | "D";

export function rejection(old: View, fresh: View, answer: CompanionDecision) {
  if (
    answer.activity !== "timber" ||
    answer.plan ||
    answer.goal ||
    answer.memoryUpdates.length ||
    answer.relationshipSummary ||
    answer.speech ||
    answer.knowledgeQuery
  )
    return "sideEffects";
  if (old.dimension !== fresh.dimension) return "dimension";
  const a = old.self,
    b = fresh.self;
  if (a.health !== b.health || (b.health ?? 0) <= 0) return "health";
  if (
    a.oxygen !== b.oxygen ||
    b.inWater ||
    b.inLava ||
    b.onFire ||
    b.suffocating
  )
    return "vitals";
  const seen = fresh.perception.nearbyHostiles;
  if (
    !seen ||
    seen.entities.some((m) => m.health !== 0) ||
    seen.candidateSearchMayBeTruncated ||
    seen.omittedEntityCandidates
  )
    return "visibility";
  if (fresh.window || a.inventory.length || b.inventory.length)
    return "inventory";
}

export async function compareDecision(
  mode: Policy,
  initial: View,
  signal: AbortSignal,
  owner: string,
  body: PlayerBody,
  ask: (signal: AbortSignal) => Promise<CompanionDecision>,
  mark: (event: "reuse" | "retry" | "interrupt" | "guardEnd") => void,
  rejected?: (why: string) => void,
) {
  signal.throwIfAborted();
  if (mode === "A") return ask(signal);
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error("cancelled"));
  });
  signal.addEventListener("abort", cancel, { once: true });
  const request = new AbortController();

  let notify: (() => void) | undefined;
  let notifications = 0;
  let checked = 0;
  const detach = body.onEvent((e) => {
    if (e.type === "state_changed" && e.visibleHostile) {
      notifications++;
      notify?.();
    }
  });
  try {
    const pending = Promise.race([
      ask(AbortSignal.any([signal, request.signal])),
      stopped,
    ]);
    let view: View;
    for (;;) {
      const contact = new Promise<void>((resolve) => {
        notify = resolve;
        if (notifications !== checked) resolve();
      });
      const result = await Promise.race([pending, contact]);
      signal.throwIfAborted();
      checked = notifications;
      view = await body.observe();
      signal.throwIfAborted();
      if (shouldInterruptWork(view, owner)) break;
      if (result && checked === notifications) return result;
      // A stale notification must not disarm the next real interruption.
    }
    mark("interrupt");
    if (mode === "B") request.abort();
    const deadline = performance.now() + 10000;
    for (;;) {
      signal.throwIfAborted();
      const threats = visibleThreats(view, owner);
      if (!threats.length) break;
      if (performance.now() > deadline) throw new Error("guard timeout");
      if (shouldInterruptWork(view, owner)) {
        const map = body.worksite?.();
        const exit =
          map &&
          escapeRoute(
            view,
            map,
            threats.map((m) => m.position),
            () => true,
          );
        if (exit?.kind !== "move_to") throw new Error("no exit");
        await body.execute(exit, signal, true, { escapeSprint: true });
      } else await delay(100, undefined, { signal });
      view = await body.observe();
    }
    mark("guardEnd");
    if (mode !== "B") {
      const answer = await Promise.race([
        pending,
        delay(1000, undefined, { signal }),
      ]);
      signal.throwIfAborted();
      view = await body.observe();
      signal.throwIfAborted();
      const why = answer ? rejection(initial, view, answer) : "timeout";
      if (mode === "C" && why) rejected?.(why);
      if (mode === "C" && answer && !why) {
        mark("reuse");
        return answer;
      }
    }
    request.abort();
    if (visibleThreats(view, owner).length) throw new Error("unsafe retry");
    mark("retry");
    const fresh = await Promise.race([ask(signal), stopped]);
    const latest = await body.observe();
    signal.throwIfAborted();
    if (
      view.dimension !== latest.dimension ||
      visibleThreats(latest, owner).length
    )
      throw new Error("unsafe answer");
    return fresh;
  } finally {
    signal.removeEventListener("abort", cancel);
    detach();
  }
}
