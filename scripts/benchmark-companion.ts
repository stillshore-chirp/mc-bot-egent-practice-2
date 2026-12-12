import { performance } from "node:perf_hooks";
import { observePlayerBody } from "../src/minecraft/player-body-observation.js";
import { observeWorksite } from "../src/minecraft/worksite.js";
import { CompanionStore } from "../src/player/store.js";
import { loadedWorld } from "../tests/support/loaded-world.js";

// No server, credentials, saved world, or persistent database required.
function measure(name: string, run: () => unknown, iterations = 25): void {
  for (let i = 0; i < 5; i++) run();
  const samples = Array.from({ length: iterations }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  const percentile = (p: number) =>
    samples[Math.ceil(iterations * p) - 1]?.toFixed(3);
  console.log(
    `${name} n=${iterations} median=${percentile(0.5)}ms p95=${percentile(0.95)}ms`,
  );
}

const bot = loadedWorld(3);
measure("observation", () => observePlayerBody(bot, undefined));
measure("close range", () =>
  observePlayerBody(bot, undefined, { closeRange: true }),
);
measure("worksite logs", () => observeWorksite(bot).targets("log"));

const store = CompanionStore.open(":memory:", {
  now: () => "2026-01-01T00:00:00.000Z",
});
try {
  for (let i = 0; i < 5000; i += 20) {
    store.remember(
      Array.from({ length: 20 }, (_, j) => ({
        kind: "episode" as const,
        content: `試験記録 ${i + j} 畑と倉庫の整備、木材の運搬、川沿いの道と橋の点検。`,
        importance: 1 + (j % 5),
        ownerQuote: null,
      })),
    );
  }
  measure("recall empty", () => store.recall("", 20));
  measure("recall common", () => store.recall("倉庫と畑の整備と木材の運搬", 8));
  measure("recall absent", () => store.recall("雪原の村", 8));
  measure("latest observed memories", () => {
    store.latestObservedLifeMemory();
    store.latestObservedChestLocation();
    store.latestObservedBedLocation();
    store.latestObservedHomePois(8);
  });
  let next = 5000;
  measure("remember batch of 20", () =>
    store.remember(
      Array.from({ length: 20 }, () => ({
        kind: "episode" as const,
        content: `試験記録 ${next++} 砂岩と石材の整理。`,
        importance: 3,
        ownerQuote: null,
      })),
    ),
  );
  for (let i = 0; i < 256; i++) store.recordMessage("owner", "fixture");
  measure("journal insert", () => store.recordMessage("owner", "fixture"), 100);
  measure("snapshot", () => store.snapshot(), 100);
} finally {
  store.close();
}
