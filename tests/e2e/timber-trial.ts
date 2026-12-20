import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { timberStep } from "../../src/control/planning.js";
import type { Survey } from "../../src/minecraft/survey.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import { SmokeError, readInventoryCount, readScore } from "./server-checks.js";

// The nearer oak requires a swim. The birch on the same bank has no
// leaves directly above its trunk. Use normal navigation, digging and
// collection, then compare the server's inventory and both stumps.
export async function timberTrial(
  s: Survey,
  body: PlayerBody,
  r: LocalRcon,
  bot: string,
) {
  const filming = process.env.COMPANION_SMOKE_TIMBER_CAPTURE === "1";
  const frames: unknown[] = [];
  const crossing = { wet: false };
  let phase = "approach";
  const sample = () => {
    const { position } = s.context();
    if (position.z >= -15 || position.y < 69.95) crossing.wet = true;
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
      "fill -25 69 -15 -3 69 -13 water",
      "fill -20 74 -12 -16 75 -8 oak_leaves[persistent=true]",
      "fill -18 70 -10 -18 74 -10 oak_log",
      "fill -8 73 -21 -4 75 -17 birch_leaves[persistent=true]",
      "fill -6 70 -19 -6 74 -19 birch_log",
      "setblock -6 75 -19 air",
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
      s.context().stock.birch_log ||
      s.block({ x: -18, y: 70, z: -10 }) !== "oak_log"
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    sample();
    timer = setInterval(sample, 80);
    const plan = () =>
      timberStep(
        s,
        s.context(),
        "原木の採取",
        (p) => p.x >= -24 && p.x <= -4 && p.z <= -8 && p.z >= -23,
      );
    const walk = plan();
    if (
      walk?.op?.kind !== "move_to" ||
      walk.expectedBlock !== "birch_log" ||
      (await body.execute(walk.op)).status !== "successful"
    )
      throw new SmokeError("MOVE_NOT_CONFIRMED");
    const cut = plan();
    phase = "dig";
    if (
      cut?.op?.kind !== "dig" ||
      cut.expectedBlock !== "birch_log" ||
      (await body.execute(cut.op)).status !== "successful"
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    phase = "collect";
    await delay(350);
    const after = volume();
    for (let i = 0; i < 15 && !s.context().stock.birch_log; i++) {
      const drop = (
        await body.observe()
      ).perception.nearbyDroppedItems?.entities.find(
        (d) => d.droppedItem?.name === "birch_log",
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
      "execute if block -18 70 -10 oak_log if block -6 70 -19 air run scoreboard players set #trunks fixture 1",
    );
    if (
      crossing.wet ||
      s.context().stock.birch_log !== 1 ||
      (await readScore(r, "#trunks", "fixture")) !== 1 ||
      (await readInventoryCount(r, bot, "birch_log", "#logs", "fixture")) !== 1
    )
      throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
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
    await r.command("fill -25 69 -15 -3 69 -13 grass_block");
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
  try {
    await r.command("setblock -18 71 -19 birch_log");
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
    const result = await body.execute({
      kind: "collect_item",
      entityId: target.id,
    });
    if (process.env.COMPANION_SMOKE_PROGRESS === "1")
      process.stdout.write("stump " + result.status + "\n");
    if (
      result.status !== "successful" ||
      (await readInventoryCount(r, bot, "birch_log", "#edge", "fixture")) !==
        1 ||
      s.block({ x: -18, y: 71, z: -19 }) !== "birch_log"
    )
      throw new SmokeError("ITEM_COLLECTION_NOT_CONFIRMED");
    return true;
  } finally {
    await r.command("clear " + bot);
    await r.command("tp " + bot + " 0.5 70 0.5");
    await r.command("setblock -18 71 -19 air");
    await r.command("kill @e[type=item,x=-20,y=69,z=-21,dx=5,dy=4,dz=5]");
    await delay(500);
  }
}
