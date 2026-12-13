import type { JourneyEvidence } from "./journey.js";
import { gatesFor, routes, type RouteName } from "./routes.js";

export interface TrialResult {
  prepared: boolean;
  journey?: JourneyEvidence;
  passed: boolean;
}

export function coverage(
  selected: readonly RouteName[],
  results: ReadonlyMap<RouteName, TrialResult>,
) {
  return selected.map((name) => {
    const config = routes[name];
    const result = results.get(name);
    const trial = result?.journey;
    const route = trial?.route;
    const gates = gatesFor(config);
    // An idle lever or a distant mob in a prepared room does not establish
    // that the actor reached or handled that condition.
    const complete =
      result?.passed === true && route?.objectiveVerified === true;
    const outcome = !result
      ? "not-run"
      : !result.prepared
        ? "fixture"
        : !route?.setupVerified
          ? "before-task"
          : !route.exitVerified
            ? "exit"
            : !route.objectiveVerified
              ? "after-exit"
              : complete
                ? "complete"
                : "verification";
    const taskReached =
      trial?.milestones.some(
        (m) => m.stage === "harvest" || m.stage === "outbound",
      ) ?? false;
    return {
      name,
      ...config,
      outcome,
      taskReached,
      terrainEvidence: route?.terrain,
      barriers: gates.map((gate, index) => {
        const p = route?.passages[index];
        return {
          kind: gate.kind,
          approached: p?.approached ?? false,
          openObserved: p?.openSeen ?? false,
          crossed: p?.crossed ?? false,
        };
      }),
      threats:
        config.threat === "separated"
          ? (trial?.barrierChecks ?? 0) > 0
          : config.threat === "encounter"
            ? (trial?.milestones.some((m) => m.stage === "nearby") ?? false)
            : undefined,
      returned:
        config.task === "explore"
          ? (route?.passages.some((p) => p.inbound && p.crossed) ?? false)
          : undefined,
    };
  });
}
