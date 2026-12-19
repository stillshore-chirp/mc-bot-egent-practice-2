import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser } from "playwright-core";
import { createDashboardSnapshot } from "../../src/app/application.js";
import { Recorder } from "../../src/dashboard/recorder.js";
import { DashboardHttpServer } from "../../src/dashboard/http-server.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import { startWork } from "../../src/player/fieldwork.js";
import type { CompanionRuntime } from "../../src/player/runtime.js";
import type { CompanionStore } from "../../src/player/store.js";
import type { LocalRcon } from "./local-rcon.js";
import { readServerPosition, readScore, SmokeError } from "./server-checks.js";

export interface DoorEvidence {
  stage: string;
  entered?: boolean;
  door?: boolean;
  gate?: boolean;
  approached?: boolean;
  ironUntouched?: boolean;
  uses: number;
  confirmed: number;
  result?: string;
}

export async function verifyIndoorDoors(
  client: MineflayerClient,
  body: PlayerBody,
  server: LocalRcon,
  botName: string,
  runtime: CompanionRuntime,
  store: CompanionStore,
  e: DoorEvidence,
) {
  const cmd = (s: string) => server.command(s);
  const check = async (condition: string) => {
    await cmd("scoreboard players set #entrance fixture 0");
    await cmd(
      "execute " +
        condition +
        " run scoreboard players set #entrance fixture 1",
    );
    return (await readScore(server, "#entrance", "fixture")) === 1;
  };
  const pair = (x: number, name: string, open: boolean) =>
    ["lower", "upper"].map(
      (half, i) =>
        `${x} ${70 + i} -2 ${name}[half=${half},facing=south,hinge=left,open=${open},powered=false]`,
    );
  const matches = (x: number, name: string, open: boolean) =>
    check(
      pair(x, name, open)
        .map((s) => "if block " + s)
        .join(" "),
    );
  const until = async (fn: () => boolean, ms = 10000) => {
    const end = Date.now() + ms;
    while (!fn()) {
      if (Date.now() > end) throw new SmokeError("SERVER_READBACK_MISMATCH");
      await delay(120);
    }
  };
  const detach = body.onEvent((event) => {
    if (event.type === "operation_failed" && event.operation === "use")
      e.result = "failed";
    if (event.type === "operation_completed" && event.operation === "use")
      e.result = event.status;
    if (event.type === "operation_dispatched" && event.operation === "use")
      e.uses++;
    if (
      event.type === "operation_completed" &&
      event.operation === "use" &&
      event.status === "successful"
    )
      e.confirmed++;
  });
  const dashboard = new DashboardHttpServer({
    host: "127.0.0.1",
    port: 0,
    localAccess: true,
    recording: {
      recorder: new Recorder(),
      status: () => runtime.recordingStatus(),
    },
    survey: client.survey,
    getSnapshot: (q) =>
      createDashboardSnapshot({ state: "connected" }, runtime, store, q),
  });
  let browser: Browser | undefined;
  try {
    await cmd("fill -6 69 -7 6 69 6 stone");
    await cmd("fill -3 70 -2 3 73 4 birch_planks hollow");
    await cmd("fill -2 70 -1 2 72 3 air");
    await cmd("setblock 0 72 -2 glowstone");
    for (const block of [
      ...pair(0, "oak_door", true),
      ...pair(-2, "iron_door", true),
    ])
      await cmd("setblock " + block + " strict");
    await cmd(
      "setblock 1 70 -2 oak_fence_gate[facing=south,open=false] strict",
    );
    await cmd("setblock 1 71 -2 air");
    await cmd("give " + botName + " dirt 1");
    await cmd("tp " + botName + " 0.5 70 -4.5");
    await until(
      () =>
        client.survey.context().position.z < -4 &&
        client.survey.block({ x: 0, y: 70, z: -2 }) === "oak_door",
    );
    if (
      !(await matches(0, "oak_door", true)) ||
      !(await matches(-2, "iron_door", true))
    )
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    e.stage = "entry";
    await delay(350);
    const move = await body.execute({
      kind: "move_to",
      position: { x: 0.5, y: 70, z: 0.9 },
      range: 0.5,
    });
    await delay(200);
    const inside = await readServerPosition(server, botName);
    e.entered =
      move.status === "successful" &&
      inside.z >= 0 &&
      (await matches(0, "oak_door", true));
    if (!e.entered) throw new SmokeError("MOVE_NOT_CONFIRMED");
    const path = process.env.COMPANION_SMOKE_DOOR_IMAGE;
    let capture: ((phase: string) => Promise<void>) | undefined;
    if (path) {
      e.stage = "camera";
      const executablePath = process.env.COMPANION_SMOKE_CHROME;
      if (!executablePath) throw new SmokeError("ISOLATED_SETUP_FAILED");
      await dashboard.start();
      browser = await chromium.launch({
        executablePath,
        headless: true,
        args: [
          "--mute-audio",
          "--disable-background-networking",
          "--no-first-run",
        ],
      });
      const page = await browser.newPage({
        viewport: { width: 760, height: 560 },
      });
      page.setDefaultTimeout(8000);
      await page.goto(
        "http://127.0.0.1:" +
          String(dashboard.address()?.port) +
          "/#view=mainCam&mode=orbit",
      );
      const main = page.locator("#mainCam");
      e.stage = "camera-cut";
      await main.locator(".cut3").click();
      e.stage = "camera-ready";
      await main.locator(".camReadout").filter({ hasText: "断面" }).waitFor();
      const canvas = main.locator(".viewport canvas").last();
      const box = await canvas.boundingBox();
      if (!box) throw new SmokeError("UNEXPECTED_FAILURE");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        box.x + box.width / 2 + 103,
        box.y + box.height / 2 - 22,
        { steps: 4 },
      );
      await page.mouse.up();
      await canvas.dispatchEvent("wheel", { deltaY: -980 });
      capture = async (phase) => {
        await delay(1400);
        await main
          .locator(".viewport")
          .screenshot({ path: path + "-" + phase + ".png" });
      };
      e.stage = "capture-open";
      await capture("open");
    }
    // Model the idle period after returning from an exploration. With no
    // prior work a new companion would immediately head out to explore.
    store.saveWork({
      ...startWork("explore", await body.observe(), false),
      status: "complete",
    });
    e.stage = "closing";
    await runtime.start();
    await until(() => e.result !== undefined);
    await delay(250);
    e.door = await matches(0, "oak_door", false);
    await capture?.("closed");
    if (!e.door || e.confirmed < 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    e.stage = "idle";
    await cmd("setblock 1 70 -2 oak_fence_gate[facing=south,open=true] strict");
    if (!(await check("if block 1 70 -2 oak_fence_gate[open=true]")))
      throw new SmokeError("WORLD_FIXTURE_FAILED");
    await until(() => e.confirmed >= 2, 12500);
    e.gate = await check("if block 1 70 -2 oak_fence_gate[open=false]");
    e.ironUntouched = await matches(-2, "iron_door", true);
    if (
      !e.gate ||
      !e.ironUntouched ||
      e.uses !== 2 ||
      !(await matches(0, "oak_door", false))
    )
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    e.stage = "distant-door";
    // Start on a bed with the only exit across its unoccupied foot.
    await cmd("fill -1 70 0 1 71 2 birch_planks");
    await cmd("fill 0 70 0 0 71 2 air");
    await cmd("setblock 0 70 0 white_bed[part=head,facing=north] strict");
    await cmd("setblock 0 70 1 white_bed[part=foot,facing=north] strict");
    await cmd("tp " + botName + " 0.5 70.5625 0.5");
    await until(
      () =>
        client.survey.context().position.y > 70.5 &&
        client.survey.block({ x: 0, y: 70, z: 0 }) === "white_bed",
    );
    await cmd("fill -3 69 4 3 73 21 birch_planks hollow");
    await cmd("fill -2 70 4 2 72 20 air");
    for (const half of pair(0, "spruce_door", true))
      await cmd("setblock " + half.replace(" -2 ", " 21 ") + " strict");
    await until(() => e.confirmed >= 3, 35000);
    e.approached =
      client.survey.context().position.z > 16 &&
      (await check(
        pair(0, "spruce_door", false)
          .map((b) => "if block " + b.replace(" -2 ", " 21 "))
          .join(" "),
      ));
    if (!e.approached || !(await matches(-2, "iron_door", true)))
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    e.stage = "done";
  } finally {
    detach();
    await browser?.close();
    if (dashboard.address()) await dashboard.close();
  }
}
