import { setTimeout as delay } from "node:timers/promises";
import { roomSchema } from "../../src/control/model.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { checkpoint, makeRoom, type Create } from "./ordeal-shared.js";
import {
  expectRconSuccess,
  readScore,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

// Start on the exposed seam at nightfall. The homestead, ore and pillagers
// under cover come from prepareOrdeal. All actions after setup are autonomous.
export async function nightReturnTrial(
  client: MineflayerClient,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  owner: string,
  create: Create,
  withRelay = false,
) {
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  const home = { x: -2, y: 70, z: 3 };
  const work = { x: 32, y: 26, z: 5 };
  const relay = withRelay
    ? {
        work,
        dimension: "overworld",
        entry: { ...work, x: 28 },
        chest: { ...work, z: 4 },
        crafting_table: { ...work, z: 6 },
        placed: ["chest", "crafting_table"],
        visits: 1,
      }
    : undefined;
  store.writeRoom(roomSchema.parse({ landmarks: { home }, relay }));
  const room = makeRoom(client, store);
  const runtime = create(body, owner, store, room);
  try {
    if (relay) {
      await r.command("fill 28 25 4 32 25 6 stone");
      await r.command("fill 28 26 4 32 27 6 air");
      await r.command("setblock 32 26 4 chest");
      await r.command("setblock 32 26 6 crafting_table");
    }
    for (const item of [
      "iron_pickaxe",
      "iron_sword",
      "stone_axe",
      "bread 4",
      "torch 8",
      "raw_iron 2",
    ])
      await expectRconSuccess(r, "give " + bot + " " + item);
    await r.command("tp " + bot + " 39.5 70 5.5 -90 0");
    await r.command("time set 12550");
    await delay(900);
    const s = client.survey;
    const initial = s.context();
    if (
      (relay &&
        (s.block(relay.chest) !== "chest" ||
          s.block(relay.crafting_table) !== "crafting_table")) ||
      initial.tick < 12541 ||
      initial.tick > 12650 ||
      initial.position.x < 39 ||
      s.block({ x: 40, y: 70, z: 5 }) !== "iron_ore" ||
      !s.beds().some((b) => !b.occupied && !b.unsafe && b.indoor)
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    const from = new Date().toISOString();
    await runtime.start();
    let approach = false,
      slept = false;
    for (let i = 0; i < 220; i++) {
      await delay(500);
      const history = store.readOutcomeHistory({
        from,
        to: new Date().toISOString(),
        limit: 200,
      }).records;
      if (
        relay &&
        !approach &&
        history.some((a) => a.operation.kind === "dig")
      ) {
        checkpoint("night-relay-dug-before-return");
        return false;
      }
      const trip = history.find((a) => a.operation.kind === "move_to");
      if (!approach && trip?.operation.kind === "move_to") {
        const at = await readServerPosition(r, bot);
        const p = trip.operation.position;
        checkpoint(
          `night-return-first-${Math.floor(p.x)}-at-${Math.floor(at.x)}`,
        );
        if (
          trip.status !== "successful" ||
          Math.hypot(
            p.x - initial.position.x,
            p.y - initial.position.y,
            p.z - initial.position.z,
          ) > 24 ||
          at.x > 34 ||
          at.x < 13
        )
          return false;
        approach = true;
      }
      if (!slept) {
        const rest = history.find(
          (a) =>
            a.operation.kind === "sleep" &&
            a.status === "successful" &&
            a.bodyEvidence.after.sleeping,
        );
        if (rest?.operation.kind !== "sleep") continue;
        const p = rest.operation.position;
        await r.command(
          `execute store success score #rest fixture run execute if block ${p.x} ${p.y} ${p.z} red_bed[occupied=true]`,
        );
        if (!approach || (await readScore(r, "#rest", "fixture")) !== 1)
          return false;
        slept = true;
        checkpoint("night-return-slept");
      }
      const now = s.context();
      if (now.day <= initial.day || now.tick >= 12541) continue;
      const last = history.at(-1);
      if (
        last?.status === "successful" &&
        !last.bodyEvidence.after.sleeping &&
        ["dig", "place", "craft", "collect_item"].includes(last.operation.kind)
      ) {
        if (
          relay &&
          (s.block(relay.chest) !== "chest" ||
            s.block(relay.crafting_table) !== "crafting_table" ||
            !roomSchema.parse(store.readRoom()).relay)
        )
          return false;
        checkpoint(`night-return-morning-${last.operation.kind}-${now.tick}`);
        return true;
      }
    }
    return false;
  } finally {
    await runtime.shutdown();
    store.close();
  }
}
