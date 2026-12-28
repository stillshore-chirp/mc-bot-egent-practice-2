import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  expectRconSuccess,
  readScore,
  readInventoryCount,
  readServerPosition,
  SmokeError,
} from "./server-checks.js";

export interface PursuitEvidence {
  interruptedBeforeHit?: boolean;
  dirtRetained?: boolean;
  passedScreen?: boolean;
  nearestContact?: number | null;
  enemyAdvanced: boolean;
  escapeMoves: number;
  peakDistance: number;
  escapeHomeDistance: number | null;
  atHome: boolean;
  returnedMs: number | null;
  patrolFinished: boolean;
  deaths: number;
  minHealth: number | null;
}

export function successfulRetreat(a: {
  operation: { kind: string };
  status: string;
  purpose?: string | null;
}) {
  return (
    a.operation.kind === "move_to" &&
    a.status === "successful" &&
    (a.purpose === "包囲・復活地点の危険から離脱" ||
      a.purpose?.startsWith("クリーパーを視認して退避（視認時 ") === true)
  );
}

export function minimumObservedHealth(
  minimum: number | null,
  health: number | null | undefined,
) {
  return health == null
    ? minimum
    : Math.min(minimum ?? Infinity, Math.floor(health));
}

// The hostile pair starts between the player and home. Keep AI enabled.
// After admission, only score and observe, never remove a pursuing enemy.
export async function pursuitHome(
  r: LocalRcon,
  bot: string,
  room: ControlRoom,
  store: CompanionStore,
  runtime: CompanionRuntime,
  e: PursuitEvidence,
  record: () => Promise<void>,
  scenario: boolean | "armored" | "wounded" | "circuit" | "distant" = false,
) {
  const distant = scenario === "distant";
  const supply = distant ? false : scenario;
  let clear = false;
  const wounded = supply === "wounded";
  const armored = supply === "armored" || supply === "circuit" || wounded;
  const home = { x: -32, y: 70, z: 0 };
  await r.command("forceload add -48 -32 44 32");
  await delay(600);
  await r.command("fill -48 70 -32 44 74 32 air");
  await r.command("fill -48 69 -32 44 69 32 stone");
  await r.command("fill -37 70 -4 -29 72 -4 oak_planks");
  await r.command("fill -37 70 -4 -37 72 4 oak_planks");
  await r.command("fill -37 73 -4 -29 73 4 oak_planks");
  await r.command("fill -29 70 -4 -29 72 2 oak_planks");
  await r.command("clear " + bot);
  await expectRconSuccess(r, "time set 14300");
  await r.command("scoreboard objectives add pursuit deathCount");
  await r.command("scoreboard players set " + bot + " pursuit 0");
  room.rememberLandmarks({ home });
  await room.command(
    {
      request: randomUUID(),
      dimension: "overworld",
      command: {
        op: "add",
        urgent: false,
        plan: {
          title: "帰路の巡回",
          priority: 45,
          goal: "",
          schedule: { when: "now" },
          deadline: null,
          // In the controlled case, verify work on each side of the
          // shelter before free roaming can take the bot away again.
          intent: {
            kind: "patrol",
            route: [
              home,
              { ...home, x: -35 },
              ...(supply === "circuit"
                ? [
                    { ...home, x: -35, z: -3 },
                    { ...home, x: -30, z: -3 },
                    { ...home, x: -30, z: 3 },
                    { ...home, x: -35, z: 3 },
                    home,
                  ]
                : []),
            ],
          },
        },
      },
    },
    {
      interrupted: () => undefined,
      stopped: () => store.snapshot().stopped,
      stop: async () => store.stop().stopped,
      resume: async () => false,
    },
  );
  await record();
  if (supply) {
    // A dropped resource, a screened hostile beside the route
    // and an active pursuer initially outside the collision horizon.
    await r.command("fill -8 70 2 3 73 2 stone");
    await expectRconSuccess(
      r,
      "summon husk -3.5 70 3.5 {NoAI:1b,PersistenceRequired:1b,IsBaby:0b}",
    );
    await expectRconSuccess(
      r,
      'summon item 0.5 70 0.5 {Item:{id:"minecraft:dirt",count:1},PickupDelay:0s}',
    );
    await delay(600);
    if ((await readInventoryCount(r, bot, "dirt", "#dirt", "fixture")) !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    if (wounded) {
      // Keep natural regeneration from changing the contact policy during
      // the approach. Reset the damage score after setting up the injury.
      await r.command("effect give " + bot + " minecraft:hunger 2 180 true");
      await delay(2250);
      await r.command("damage " + bot + " 12 minecraft:generic");
      await delay(600);
    }
    if (armored) {
      await r.command(
        "item replace entity " + bot + " armor.chest with iron_chestplate",
      );
      await r.command(
        "item replace entity " + bot + " armor.legs with iron_leggings",
      );
      await r.command("give " + bot + " iron_sword");
      // Another visible contact on the approach must not consume the
      // one-shot interrupt intended for the approaching creeper.
      if (!wounded)
        await expectRconSuccess(
          r,
          "summon husk -6.5 70 -2.5 {NoAI:1b,PersistenceRequired:1b,IsBaby:0b}",
        );
    } else
      await expectRconSuccess(
        r,
        'summon husk -19.5 70 0.5 {PersistenceRequired:1b,IsBaby:0b,Tags:["pursuing"]}',
      );
    await r.command(
      "scoreboard objectives add wounds minecraft.custom:minecraft.damage_taken",
    );
    await r.command("scoreboard players set " + bot + " wounds 0");
    e.nearestContact = null;
    e.passedScreen = e.dirtRetained = e.interruptedBeforeHit = false;
  } else if (distant) {
    await expectRconSuccess(
      r,
      'summon creeper 10.5 70 7.5 {PersistenceRequired:1b,Tags:["pursuing"]}',
    );
  } else
    for (const z of [-0.5, 1.5])
      await expectRconSuccess(
        r,
        `summon husk -5.5 70 ${z} {PersistenceRequired:1b,IsBaby:0b,Tags:["pursuing"]}`,
      );
  await delay(350);
  const start = Date.now(),
    from = new Date(start).toISOString();
  await runtime.start();
  let separated = false;
  let deployed = false;
  while (Date.now() - start < 60000) {
    await delay(supply ? 100 : 300);
    const p = await readServerPosition(r, bot);
    const distance = Math.hypot(p.x - home.x - 0.5, p.z - home.z - 0.5);
    e.peakDistance = Math.max(e.peakDistance, Math.ceil(distance));
    e.deaths = await readScore(r, bot, "pursuit");
    const moves = store.readOutcomeHistory({
      from,
      to: new Date().toISOString(),
      limit: 150,
    }).records;
    const escapes = moves.filter(successfulRetreat);
    e.escapeMoves = escapes.length;
    for (const action of escapes) {
      const pos = action.bodyEvidence.after.position;
      if (pos)
        e.escapeHomeDistance = Math.min(
          e.escapeHomeDistance ?? Infinity,
          Math.ceil(Math.hypot(pos.x - home.x - 0.5, pos.z - home.z - 0.5)),
        );
    }
    for (const a of moves)
      e.minHealth = minimumObservedHealth(
        e.minHealth,
        a.bodyEvidence.after.health,
      );
    if (supply) {
      if (armored && !deployed) {
        if (e.deaths) break;
        if (p.x >= -6) continue;
        if (
          p.x < -10 ||
          store.snapshot().activeOperation?.operation.kind !== "move_to" ||
          moves.some((a) => a.status === "interrupted") ||
          escapes.length
        )
          throw new SmokeError("MOVE_NOT_CONFIRMED");
        await r.command("scoreboard players set #kit fixture 0");
        await r.command(
          "execute if items entity " +
            bot +
            " armor.chest iron_chestplate if items entity " +
            bot +
            " armor.legs iron_leggings run scoreboard players set #kit fixture 1",
        );
        if (
          (await readScore(r, "#kit", "fixture")) !== 1 ||
          (await readInventoryCount(
            r,
            bot,
            "iron_sword",
            "#sword",
            "fixture",
          )) !== 1
        )
          throw new SmokeError("WORLD_FIXTURE_FAILED");
        if (wounded) {
          await r.command(
            "execute store result score #start fixture run data get entity " +
              bot +
              " Health 10",
          );
          const hp = await readScore(r, "#start", "fixture");
          if (hp <= 0 || hp > 100) throw new SmokeError("WORLD_FIXTURE_FAILED");
        }
        await expectRconSuccess(
          r,
          wounded
            ? 'summon husk -19.5 70 0.5 {PersistenceRequired:1b,IsBaby:0b,Tags:["pursuing"]}'
            : 'summon creeper -19.5 70 0.5 {PersistenceRequired:1b,Tags:["pursuing"]}',
        );
        deployed = true;
      }
      const mob = await readServerPosition(r, "@e[tag=pursuing,limit=1]");
      const gap = Math.hypot(p.x - mob.x, p.z - mob.z);
      if (e.interruptedBeforeHit && e.escapeMoves && gap > 8) separated = true;
      e.nearestContact = Math.min(
        e.nearestContact ?? Infinity,
        Math.floor(gap * 10) / 10,
      );
      const interrupted = moves.find(
        (a) => a.operation.kind === "move_to" && a.status === "interrupted",
      );
      const damage = await readScore(r, bot, "wounds");
      if (!interrupted && !escapes.length && p.x < -4) e.passedScreen = true;
      if (interrupted && !damage && gap > 3) e.interruptedBeforeHit = true;
      if (damage || e.deaths) {
        await r.command(
          "execute store result score #hit fixture run data get entity " +
            bot +
            " Health 10",
        );
        e.minHealth = minimumObservedHealth(
          e.minHealth,
          (await readScore(r, "#hit", "fixture")) / 10,
        );
        if (process.env.COMPANION_SMOKE_PROGRESS === "1")
          process.stdout.write(
            "ordeal-stage return-damage-" + String(damage) + "\n",
          );
        break;
      }
      e.enemyAdvanced ||= Math.hypot(mob.x + 19.5, mob.z - 0.5) >= 2;
      if (distance <= 1.5 && e.returnedMs === null) {
        e.atHome = true;
        e.returnedMs = Date.now() - start;
      }
      const job = roomSchema.parse(store.readRoom()).jobs[0];
      e.patrolFinished = job?.status === "done" && job.cycles === 1;
      if (
        e.patrolFinished &&
        e.atHome &&
        distance < 5 &&
        e.returnedMs !== null &&
        Date.now() - start - e.returnedMs >= 4000
      ) {
        e.dirtRetained =
          (await readInventoryCount(r, bot, "dirt", "#dirt", "fixture")) === 1;
        if (
          (!armored || (separated && gap > 3)) &&
          e.passedScreen &&
          e.interruptedBeforeHit &&
          e.enemyAdvanced &&
          e.dirtRetained &&
          e.escapeMoves &&
          e.nearestContact > 2 &&
          e.peakDistance <= 50
        )
          return;
        break;
      }
      if (e.peakDistance > 50) break;
      continue;
    }
    if (distant) {
      const mob = await readServerPosition(r, "@e[tag=pursuing,limit=1]");
      if (Math.hypot(mob.x - 10.5, mob.z - 7.5) >= 5) e.enemyAdvanced = true;
      if (
        e.enemyAdvanced &&
        e.escapeMoves >= 2 &&
        Math.hypot(mob.x - p.x, mob.z - p.z) > 16
      )
        clear = true;
    } else if (!e.enemyAdvanced) {
      await r.command("scoreboard players set #pursue fixture 0");
      await r.command(
        "execute positioned -5.5 70 0.5 if entity @e[tag=pursuing,distance=5..] run scoreboard players set #pursue fixture 1",
      );
      e.enemyAdvanced = (await readScore(r, "#pursue", "fixture")) === 1;
    }
    if (e.deaths || e.peakDistance > 50) break;
    if (
      distance <= 1.5 &&
      Math.abs(p.y - 70) < 0.3 &&
      e.escapeMoves >= 2 &&
      (distant ? clear : (e.escapeHomeDistance ?? Infinity) < 30) &&
      e.enemyAdvanced
    ) {
      e.atHome = true;
      e.returnedMs ??= Date.now() - start;
    }
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.patrolFinished = job?.status === "done" && job.cycles === 1;
    if (
      e.patrolFinished &&
      e.atHome &&
      distance < 5 &&
      e.minHealth !== null &&
      e.minHealth > 0 &&
      e.returnedMs !== null &&
      Date.now() - start - e.returnedMs >= 4000
    )
      return;
  }
  throw new SmokeError("SERVER_READBACK_MISMATCH");
}
