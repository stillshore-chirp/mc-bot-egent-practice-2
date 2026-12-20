import { setTimeout as delay } from "node:timers/promises";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import { companionDecisionSchema } from "../../src/player/agent.js";
import { InferenceBlocked } from "../../src/player/inference-budget.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { expectRconSuccess, readScore, SmokeError } from "./server-checks.js";

export interface ReleaseEvidence {
  openedChest: boolean;
  helmetTransferred: boolean;
  inspectionClosed: boolean;
  helmetWorn: boolean;
  releaseMs: number | null;
  blockedDecisions: number;
}

// One scripted decision, no provider. The helmet is in a chest that was
// empty during the initial passive search. Never hand equipment to the bot.
export async function chestReleaseTrial(
  r: LocalRcon,
  bot: string,
  ownerUsername: string,
  body: PlayerBody,
  e: ReleaseEvidence,
) {
  await r.command("fill -4 70 -4 4 74 4 air");
  await r.command("fill -4 69 -4 4 69 4 stone");
  await r.command("clear " + bot);
  await expectRconSuccess(r, "setblock 0 70 -2 chest[facing=south]");
  await expectRconSuccess(r, "time set 12530");
  await delay(500);
  const store = CompanionStore.open(":memory:", { ownerUsername });
  let started = 0;
  const runtime = new CompanionRuntime({
    store,
    body,
    ownerUsername,
    minWaitMs: 1000,
    say: async () => undefined,
    agent: {
      async decide() {
        if (started) {
          e.blockedDecisions++;
          throw new InferenceBlocked("day");
        }
        await expectRconSuccess(
          r,
          "item replace block 0 70 -2 container.0 with iron_helmet",
        );
        started = Date.now();
        return companionDecisionSchema.parse({
          speech: null,
          goal: {
            title: "Collect a helmet",
            successCondition: "Observe it in inventory.",
            source: "self",
          },
          plan: {
            purpose: "Check the chest and take the helmet.",
            steps: [
              {
                operation: {
                  kind: "open_window",
                  target: { kind: "block", position: { x: 0, y: 70, z: -2 } },
                },
                expectedOutcome: "Observe the chest.",
              },
              {
                operation: {
                  kind: "window_transfer",
                  item: "iron_helmet",
                  count: 1,
                  direction: "window_to_inventory",
                },
                expectedOutcome: "Observe the helmet in inventory.",
              },
            ],
          },
          memoryUpdates: [],
          relationshipSummary: null,
          waitMs: 5000,
          knowledgeQuery: null,
        });
      },
    },
  });
  try {
    const end = Date.now() + 45000;
    await runtime.start();
    while (Date.now() < end) {
      await delay(200);
      if (!started) continue;
      const outcomes = store
        .readRecentOutcomes()
        .filter(
          (o) =>
            Date.parse(o.observedAt) >= started && o.status === "successful",
        );
      e.openedChest ||= outcomes.some(
        (o) => o.operation.kind === "open_window",
      );
      e.helmetTransferred ||= outcomes.some(
        (o) =>
          o.operation.kind === "window_transfer" &&
          o.operation.item === "iron_helmet",
      );
      const view = await body.observe();
      if (
        e.helmetTransferred &&
        view.window === null &&
        outcomes.some((o) => o.operation.kind === "window_close")
      ) {
        e.inspectionClosed = true;
        e.releaseMs ??= Date.now() - started;
      }
      if (
        !e.helmetWorn &&
        e.inspectionClosed &&
        view.self.equipment.head?.name === "iron_helmet"
      ) {
        await r.command("scoreboard players set #head fixture 0");
        await r.command(
          "execute if items entity " +
            bot +
            " armor.head minecraft:iron_helmet unless items block 0 70 -2 container.0 minecraft:iron_helmet run scoreboard players set #head fixture 1",
        );
        e.helmetWorn = (await readScore(r, "#head", "fixture")) === 1;
      }
      if (Date.now() - started > 12000) break;
    }
    const final = await body.observe();
    if (
      !e.openedChest ||
      !e.helmetTransferred ||
      !e.inspectionClosed ||
      !e.helmetWorn ||
      e.blockedDecisions !== 1 ||
      final.window !== null ||
      final.self.equipment.head?.name !== "iron_helmet"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await runtime.shutdown();
    store.close();
  }
}
