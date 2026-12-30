import { startWork, nextWork, recordWork } from "../../src/player/fieldwork.js";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fieldPlanks, timberStep } from "../../src/control/planning.js";
import type { Survey } from "../../src/minecraft/survey.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import { SmokeError, readInventoryCount, readScore } from "./server-checks.js";

export async function treePostsTrial(
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  checkpoint: (stage: string) => void,
) {
  if (!body.worksite) throw new SmokeError("WORLD_FIXTURE_FAILED");
  try {
    for (const cmd of [
      "clear " + bot,
      "fill -16 207 -26 0 207 -14 grass_block",
      "fill -10 208 -19 -10 209 -19 birch_log",
      "fill -10 208 -22 -10 211 -22 birch_log",
      "fill -11 208 -22 -11 210 -22 birch_planks",
      "setblock -10 212 -22 birch_leaves[persistent=true]",
      "fill -6 211 -22 -2 212 -18 birch_leaves[persistent=true]",
      "fill -4 208 -20 -4 211 -20 birch_log",
      "setblock -4 212 -20 air",
      "give " + bot + " stone_axe",
      "tp " + bot + " -12.5 208 -19.5 -90 0",
    ])
      await r.command(cmd);
    await delay(500);
    const start = await body.observe();
    const work = startWork("timber", start, true);
    const map = body.worksite();
    const candidates = map.targets("log");
    checkpoint(
      `posts-candidates-${candidates.length}-posts-${candidates.filter((t) => t.position.x === -10).length}`,
    );
    const first = nextWork(work, start, map);
    if (
      first?.kind !== "move_to" ||
      first.position.x !== -3.5 ||
      !candidates.length
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    for (let i = 0; i < 18; i++) {
      const before = await body.observe();
      const op = i === 0 ? first : nextWork(work, before, body.worksite());
      if (!op) break;
      if (op.kind === "dig" && op.position.x !== -4)
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const result = await body.execute(op);
      checkpoint("posts-" + op.kind + "-" + result.status);
      await delay(350);
      recordWork(
        work,
        op,
        result.status === "successful",
        before,
        await body.observe(),
        body.worksite(),
      );
    }
    const logs = await readInventoryCount(
      r,
      bot,
      "birch_log",
      "#logs",
      "fixture",
    );
    const expected = [
      "-10 208 -19 birch_log",
      "-10 209 -19 birch_log",
      ...Array.from({ length: 4 }, (_, i) => `-10 ${208 + i} -22 birch_log`),
      ...Array.from({ length: 3 }, (_, i) => `-11 ${208 + i} -22 birch_planks`),
      ...Array.from({ length: 4 }, (_, i) => `-4 ${208 + i} -20 air`),
    ];
    await r.command("scoreboard players set #posts fixture 0");
    await r.command(
      "execute " +
        expected.map((check) => "if block " + check).join(" ") +
        " run scoreboard players set #posts fixture 1",
    );
    const kept = await readScore(r, "#posts", "fixture");
    const remaining = body.worksite().targets("log");
    checkpoint(
      `posts-${work.status}-logs-${logs}-structure-${kept}-remaining-${remaining.length}`,
    );
    if (
      work.status !== "complete" ||
      logs !== 4 ||
      kept !== 1 ||
      remaining.length > 0 ||
      candidates.some((t) => t.position.x !== -4)
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
  } finally {
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("fill -16 207 -26 0 213 -14 air");
  }
}

// The nearer oak requires a swim. The birch on the same bank has no
// leaves directly above its trunk. Use normal navigation, digging and
// collection, then compare the server's inventory and both stumps.
export async function timberTrial(
  s: Survey,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  for (const scene of [
    "same",
    "bridge",
    "retry",
    "detour",
    "river",
    "wide",
  ] as const)
    await harvest(s, body, r, bot, scene);
  return true;
}

async function harvest(
  s: Survey,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  scene: "same" | "bridge" | "retry" | "detour" | "river" | "wide",
) {
  const log = scene === "same" || scene === "retry" ? "birch_log" : "oak_log";
  const filming =
    scene === "same" && process.env.COMPANION_SMOKE_TIMBER_CAPTURE === "1";
  const frames: unknown[] = [];
  const crossing = { wet: false };
  let phase = "approach";
  const sample = () => {
    const { position } = s.context();
    if ((scene === "same" && position.z >= -15) || position.y < 69.95)
      crossing.wet = true;
    if (filming) frames.push({ phase, view: s.live() });
  };
  const volume = () =>
    filming
      ? s
          .volume()
          .filter((p) => Math.abs(p.x + 16) <= 48 && Math.abs(p.z + 16) <= 48)
      : [];
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    for (const command of [
      "time set 3000",
      ...(scene === "wide" ? ["fill -36 69 -18 0 69 -13 water"] : []),
      "fill -25 69 -15 -3 69 -13 water",
      ...(scene === "wide" ? ["fill -36 69 -17 0 69 -17 seagrass"] : []),
      ...(scene === "river" ? ["fill -36 69 -15 0 69 -13 water"] : []),
      ...(scene === "bridge" || scene === "retry"
        ? ["fill -18 69 -15 -18 69 -13 oak_planks"]
        : []),
      ...(scene === "detour" ? ["fill -21 69 -15 -21 69 -13 grass_block"] : []),
      "fill -20 74 -12 -16 75 -8 oak_leaves[persistent=true]",
      "fill -18 70 -10 -18 74 -10 oak_log",
      "fill -8 73 -21 -4 75 -17 birch_leaves[persistent=true]",
      "fill -6 70 -19 -6 74 -19 birch_log",
      "setblock -6 75 -19 air",
      ...(scene === "detour" || scene === "river" || scene === "wide"
        ? ["fill -6 70 -19 -6 74 -19 air"]
        : []),
      "setblock -13 70 -16 poppy",
      "setblock -10 70 -21 dandelion",
      "setblock -8 70 -16 azure_bluet",
      "tp " + bot + " -17.5 70 -18.5 -90 0",
      "give " + bot + " stone_axe",
    ])
      await r.command(command);
    await delay(600);
    const before = volume();
    if (
      s.context().stock[log] ||
      s.block({ x: -18, y: 70, z: -10 }) !== "oak_log"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    sample();
    timer = setInterval(sample, 80);
    let held: { x: number; y: number; z: number } | undefined;
    const plan = () =>
      timberStep(
        s,
        s.context(),
        "原木の採取",
        (p) => p.x >= -24 && p.x <= -4 && p.z <= -8 && p.z >= -23,
        undefined,
        [],
        undefined,
        (p) => p.x !== held?.x || p.y !== held.y || p.z !== held.z,
      );
    if (scene === "retry") {
      const original = plan();
      if (
        original?.op?.kind !== "move_to" ||
        original.expectedBlock !== "oak_log"
      )
        throw new SmokeError("WORLD_FIXTURE_FAILED");
      const { x, y, z } = original.op.position;
      held = { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
    }
    const walk = plan();
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log(
        "timber-case",
        scene,
        walk?.op?.kind,
        walk?.timberWater?.length,
        walk?.expectedBlock,
      );
    if (
      walk?.op?.kind !== "move_to" ||
      walk.expectedBlock !== log ||
      walk.timberWater === undefined ||
      (scene === "wide" &&
        (walk.timberWater.length !== 6 ||
          !walk.timberWater.some((p) => s.block(p) === "seagrass") ||
          Math.floor(walk.op.position.z) !== -12)) ||
      (
        await body.execute(walk.op, undefined, false, {
          timberWater: walk.timberWater,
        })
      ).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    if (scene === "wide" && Math.floor(s.context().position.z) !== -12)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    let cut = plan();
    // Adjacent to a trunk the upper log can hide the stump centre.
    // Only permit one verified, dry repositioning on new approaches.
    if (
      scene !== "same" &&
      cut?.op?.kind === "move_to" &&
      cut.expectedBlock === log &&
      cut.op.range < 1 &&
      cut.timberWater?.length === 0
    ) {
      const start = s.context().position;
      const result = await body.execute(cut.op, undefined, false, {
        timberWater: [],
      });
      const end = s.context().position;
      if (
        result.status !== "successful" ||
        Math.hypot(start.x - end.x, start.z - end.z) < 0.5
      )
        throw new SmokeError("MOVE_NOT_CONFIRMED");
      cut = plan();
    }
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      console.log("timber-arrival", scene, cut?.op?.kind, crossing.wet);
    if ((await body.observe()).self.inWater !== false)
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    phase = "dig";
    if (
      cut?.op?.kind !== "dig" ||
      cut.expectedBlock !== log ||
      (await body.execute(cut.op)).status !== "successful"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    phase = "collect";
    await delay(350);
    const after = volume();
    for (let i = 0; i < 15 && !s.context().stock[log]; i++) {
      const drop = (
        await body.observe()
      ).perception.nearbyDroppedItems?.entities.find(
        (d) => d.droppedItem?.name === log,
      );
      if (drop) {
        await body.execute({ kind: "collect_item", entityId: drop.id });
        break;
      }
      await delay(100);
    }
    phase = "done";
    await delay(500);
    clearInterval(timer);
    await r.command("scoreboard players set #trunks fixture 0");
    await r.command(
      scene === "same" || scene === "retry"
        ? "execute if block -18 70 -10 oak_log if block -6 70 -19 air run scoreboard players set #trunks fixture 1"
        : "execute if block -18 70 -10 air if block -6 70 -19 " +
            (scene === "bridge" ? "birch_log" : "air") +
            " run scoreboard players set #trunks fixture 1",
    );
    if (
      crossing.wet !== (scene === "river" || scene === "wide") ||
      s.context().stock[log] !== 1 ||
      (await readScore(r, "#trunks", "fixture")) !== 1 ||
      (await readInventoryCount(r, bot, log, "#logs", "fixture")) !== 1
    )
      throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
    if (scene === "wide" || scene === "retry") {
      const local = fieldPlanks(s, s.context().stock);
      if (
        local?.op?.kind !== "craft" ||
        (await body.execute(local.op)).status !== "successful" ||
        (await readInventoryCount(
          r,
          bot,
          scene === "retry" ? "birch_planks" : "oak_planks",
          "#logs",
          "fixture",
        )) !== 4 ||
        (await readInventoryCount(r, bot, log, "#logs", "fixture")) !== 0
      )
        throw new SmokeError("SERVER_READBACK_MISMATCH");
    }
    if (filming)
      await writeFile(
        "test-results/timber-capture.json",
        JSON.stringify({ before, after, frames }),
        { mode: 0o600 },
      );
    return true;
  } finally {
    clearInterval(timer);
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command(
      scene === "wide"
        ? "fill -36 69 -18 0 69 -13 grass_block"
        : scene === "river"
          ? "fill -36 69 -15 0 69 -13 grass_block"
          : "fill -25 69 -15 -3 69 -13 grass_block",
    );
    await r.command("fill -20 70 -21 -4 76 -8 air");
    await r.command("kill @e[type=item,x=-24,y=68,z=-22,dx=22,dy=10,dz=15]");
    await delay(600);
  }
}

// Reproduce the fractional positions of an item resting against the far
// edge of the stump. Ordinary pickup must work without breaking the trunk.
export async function edgeTrial(
  s: Survey,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  await pickupAtEdge(s, body, r, bot, false);
  await pickupAtEdge(s, body, r, bot, true);
  await pickupAtEdge(s, body, r, bot, false, "birch_leaves");
  return pickupAtEdge(s, body, r, bot, true, "birch_leaves");
}
async function pickupAtEdge(
  s: Survey,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
  secured: boolean,
  cover: "birch_log" | "birch_leaves" = "birch_log",
) {
  try {
    await r.command(
      "setblock -18 71 -19 " +
        (cover === "birch_log" ? cover : "birch_leaves[persistent=true]"),
    );
    await r.command("tp " + bot + " -17.48 70 -17.33 180 35");
    await r.command(
      'summon item -17.81 70 -18.88 {Item:{id:"minecraft:birch_log",count:1},Motion:[0.0d,0.0d,0.0d]}',
    );
    await delay(750);
    const target = (
      await body.observe()
    ).perception.nearbyDroppedItems?.entities.find(
      (d) => d.droppedItem?.name === "birch_log",
    );
    if (!target || target.distance < 1.4 || s.context().stock.birch_log)
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    // Ordinary automatic collection carries a live passage check even
    // when no door exists. Verify that both the old and guarded path work.
    let checked = 0;
    const result = await body.execute(
      {
        kind: "collect_item",
        entityId: target.id,
      },
      undefined,
      false,
      secured
        ? {
            securePassage: () => {
              checked++;
              return true;
            },
          }
        : undefined,
    );
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      process.stdout.write(
        `ordeal-stage stump-${cover}-${result.itemCollectionOutcome ?? "none"}-held-${s.context().stock.birch_log ?? 0}\n`,
      );
    if (secured && checked < 12)
      throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      process.stdout.write("stump " + result.status + "\n");
    if (
      result.status !== "successful" ||
      result.itemCollectionOutcome !== "collected" ||
      s.context().stock.birch_log !== 1 ||
      (await readInventoryCount(r, bot, "birch_log", "#edge", "fixture")) !==
        1 ||
      s.block({ x: -18, y: 71, z: -19 }) !== cover
    )
      throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
    // Use the same log without any resupply or reset between operations.
    const next = fieldPlanks(s, s.context().stock);
    if (
      next?.op?.kind !== "craft" ||
      next.op.item !== "birch_planks" ||
      (await body.execute(next.op)).status !== "successful" ||
      (await readInventoryCount(r, bot, "birch_log", "#edge", "fixture")) !==
        0 ||
      (await readInventoryCount(r, bot, "birch_planks", "#edge", "fixture")) !==
        4 ||
      s.block({ x: -18, y: 71, z: -19 }) !== cover
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    process.stdout.write(
      `ordeal-stage stump-${secured ? "guarded" : "ordinary"}-planks-4\n`,
    );
    return true;
  } finally {
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("setblock -18 71 -19 air");
    await r.command("kill @e[type=item,x=-20,y=69,z=-21,dx=5,dy=4,dz=5]");
    await delay(500);
  }
}
