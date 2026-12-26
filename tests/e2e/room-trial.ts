import {
  CompanionAgent,
  type CompanionResponsesClient,
} from "../../src/player/agent.js";
import { randomUUID } from "node:crypto";
import { Recorder } from "../../src/dashboard/recorder.js";

import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { verifyRoomViews } from "./room-views.js";
import { verifyPanelWidths, verifySpectator } from "./room-layout.js";
import { ControlRoom } from "../../src/control/room.js";
import { roomSchema } from "../../src/control/model.js";
import { createDashboardSnapshot } from "../../src/app/application.js";
import { DashboardHttpServer } from "../../src/dashboard/http-server.js";
import { CompanionRuntime } from "../../src/player/runtime.js";
import { CompanionStore } from "../../src/player/store.js";
import type { MineflayerClient } from "../../src/minecraft/mineflayer-client.js";
import type { PlayerBody } from "../../src/minecraft/player-body.js";
import type { LocalRcon } from "./local-rcon.js";
import {
  readServerPosition,
  readInventoryCount,
  readScore,
  SmokeError,
} from "./server-checks.js";

export interface RoomEvidence {
  cultivated?: boolean;
  fertilized?: boolean;
  herdProtected?: boolean;
  dailyOps?: string[];
  dailyReadback?: number[];
  supplied?: boolean;
  crafted?: boolean;
  gathered?: boolean;
  escaped?: number;
  iron?: boolean;
  rested?: boolean;
  slept?: boolean;
  concurrentJob?: boolean;
  recent?: string[];
  perspectives?: number;
  expandedViews?: boolean;
  history?: boolean;
  replayLocked?: boolean;
  activityReplay?: boolean;
  historyBytes?: number;
  detached?: boolean;
  presetCount?: number;
  pilotDistance?: number;
  captureMs?: number;
  loadMs?: number;
  clicked3D?: boolean;
  replayDelta?: number;
  controls?: boolean;
  linkedProposal?: boolean;
  traceChecks?: Record<string, boolean>;
  stage: string;
  errors: number;
  live: number;
  tiles: number;
  hidden?: boolean;
  placed?: number;
  repaired?: boolean;
  arch?: number;
  opening?: boolean;
  preflight?: boolean;
  phased?: boolean;
  proposalHeld?: boolean;
  stockHeld?: boolean;
  browserPicked?: boolean;
  narrow?: boolean;
  chestDisplay?: number;
  requestsPerSecond?: number;
  tileMaxMs?: number;
  held?: number;
  chest?: number;
  operation?: string;
  lastReason?: string;
  status?: string;
  job?: string;
  phase?: string;
  stopHeld?: boolean;
  arrived?: boolean;
  harvested?: boolean;
  dependentBuild?: number;
  finalStock?: number;
}
export async function verifyRoom(
  client: MineflayerClient,
  body: PlayerBody,
  rcon: LocalRcon,
  botName: string,
  owner: string,
  e: RoomEvidence,
  dailyOnly = false,
) {
  const executablePath = process.env.COMPANION_SMOKE_CHROME;
  if (!executablePath) throw new SmokeError("ISOLATED_SETUP_FAILED");
  await rcon.command("weather clear");
  await rcon.command("fill -13 69 -13 13 69 13 grass_block");
  await rcon.command("fill -10 69 -8 -6 69 7 water");
  await rcon.command("fill -6 70 -9 5 71 -6 stone_bricks");
  await rcon.command("fill -6 72 -9 5 72 -6 moss_block");
  await rcon.command("fill 6 70 4 7 72 5 oak_log");
  await rcon.command("fill 5 73 3 8 74 6 oak_leaves[persistent=true]");
  // Distinct silhouettes and a foreground canopy for the visibility controls.
  for (let step = 0; step < 3; step++) {
    const z = -3 - step;
    if (step)
      await rcon.command(`fill -1 70 ${z} 1 ${69 + step} ${z} stone_bricks`);
    await rcon.command(
      `fill -1 ${70 + step} ${z} 1 ${70 + step} ${z} birch_stairs[facing=north]`,
    );
    for (const x of [-2, 2])
      await rcon.command(
        `fill ${x} 70 ${z} ${x} ${70 + step} ${z} stone_bricks`,
      );
  }
  for (const x of [-2, 2]) await rcon.command(`setblock ${x} 73 -5 lantern`);
  await rcon.command("fill -6 70 3 -2 70 3 oak_fence[east=true,west=true]");
  await rcon.command("fill 2 70 3 5 70 3 oak_fence[east=true,west=true]");
  await rcon.command("fill 3 70 -4 3 71 -2 glass_pane[north=true,south=true]");
  await rcon.command("fill -5 70 -4 -5 73 -4 birch_log");
  await rcon.command("fill -6 73 -5 -4 74 -3 cherry_leaves[persistent=true]");
  await rcon.command("fill -4 70 4 -4 72 4 oak_log");
  await rcon.command("fill -5 73 3 -2 74 5 oak_leaves[persistent=true]");
  await rcon.command("setblock 2 70 0 chest[facing=west]");
  await rcon.command(
    "item replace block 2 70 0 container.0 with minecraft:oak_log 2",
  );
  const store = CompanionStore.open(":memory:", { ownerUsername: owner });
  store.writeRoom({ mode: "queue" });
  const recorder = new Recorder();
  // Only the provider transport is replaced. Build and validate a real consultation.
  const agent = new CompanionAgent({
    recorder,
    model: "fixture",
    persona: {
      version: 1,
      name: "Builder",
      speakingStyle: "簡潔に話す",
      values: ["観測"],
      operatingPrinciples: ["結果を確かめる"],
      prohibitions: ["秘密を保存しない"],
    },
    client: {
      responses: {
        async create({ input }: { input: string }) {
          if (
            (JSON.parse(input) as { request?: string }).request !== "施工試験"
          )
            throw Error();
          const span = (from: number, to: number, y: number, end: number) => ({
            a: { x: -2, y, z: from },
            b: { x: -2, y: end, z: to },
            stage: "shell" as const,
            item: "oak_planks",
            hollow: false,
          });
          const proposal = {
            rationale: "通路を確保するため中央を空ける",
            text: "設計案を確認してください。",
            question: true,
            proposal: null,
            design: {
              title: "門型フレーム",
              parts: [
                span(-1, -1, 70, 71),
                span(1, 1, 70, 71),
                span(-1, 1, 72, 72),
              ],
            },
          };
          return {
            status: "completed",
            output_text: JSON.stringify(proposal),
            usage: {
              input_tokens: 120,
              output_tokens: 90,
              input_tokens_details: { cached_tokens: 0 },
            },
          };
        },
      },
    } as unknown as CompanionResponsesClient,
  });
  const room = new ControlRoom(store, client.survey, agent, recorder);
  client.animalCheck = (p, dim) => room.animalContext(p, dim);
  client.excluded = (p, dim) => room.excludes(p, dim);
  const runtime = new CompanionRuntime({
    recorder,
    ownerUsername: owner,
    body,
    store,
    room,
    agent,
    say: async () => undefined,
  });

  let maxMs = 0;
  let actionFrame: { at: number; goal: string; kind: string } | undefined;
  const server = new DashboardHttpServer({
    host: "127.0.0.1",
    port: 0,
    localAccess: true,
    recording: {
      recorder,
      status: () => {
        const frame = runtime.recordingStatus();
        const kind = frame.currentOperation?.kind;
        if (
          kind &&
          frame.executingHead &&
          frame.mission?.status === "working" &&
          (kind === "place" || actionFrame?.kind !== "place")
        ) {
          actionFrame = { at: Date.now(), goal: frame.mission.goal, kind };
        }
        return frame;
      },
    },
    survey: {
      volume: () => client.survey.volume(),
      live: () => client.survey.live(),
      terrain: (params) => {
        const start = performance.now();
        const value = client.survey.terrain(params);
        maxMs = Math.max(maxMs, performance.now() - start);
        return value;
      },
    },
    getSnapshot: (q) =>
      createDashboardSnapshot({ state: "connected" }, runtime, store, q),
    control: {
      read: (since, version) => room.snapshot(since, version),
      send: (input) => runtime.control(input),
    },
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--mute-audio", "--disable-background-networking", "--no-first-run"],
  });
  let dailyStart = 0;
  try {
    await server.start();
    await runtime.start();
    const root = `http://127.0.0.1:${server.address()?.port ?? 0}`;
    const page = await browser.newPage({
      locale: "ja-JP",
      viewport: { width: 1520, height: 1020 },
    });
    page.setDefaultTimeout(7500);
    page.on("pageerror", () => e.errors++);
    page.on("response", (r) => {
      if (r.ok() && r.url().endsWith("/api/live")) e.live++;
      if (r.ok() && r.url().includes("/api/terrain?")) e.tiles++;
    });
    const state = () => roomSchema.parse(store.readRoom());
    async function until(fn: () => boolean, ms = 7000, allowWaiting = false) {
      const end = Date.now() + ms;
      while (!fn()) {
        if (
          Date.now() > end ||
          (!allowWaiting && state().jobs[0]?.status === "waiting")
        )
          throw Error();
        await delay(200);
      }
    }
    e.stage = "local-open";
    await page.goto(root);
    await page.waitForSelector("#dashboard:visible");
    if (await page.locator("#token-input").count()) throw Error();
    const makeBedrooms = async () => {
      await rcon.command("fill 2 70 -4 6 72 -2 air");
      await rcon.command("fill 2 69 -4 6 69 -2 stone");
      await rcon.command("fill 3 73 -5 6 73 -1 stone");
      await rcon.command("fill 6 70 -5 6 72 -1 stone");
      await rcon.command("fill 3 70 -5 6 72 -5 stone");
      await rcon.command("fill 3 70 -1 6 72 -1 stone");
      await rcon.command("setblock 1 70 2 white_bed[facing=east,part=head]");
      await rcon.command("setblock 0 70 2 white_bed[facing=east,part=foot]");
      await rcon.command("setblock 5 70 -3 white_bed[facing=east,part=head]");
      await rcon.command("setblock 4 70 -3 white_bed[facing=east,part=foot]");
      await until(
        () =>
          client.survey
            .beds()
            .some((b) => b.indoor && b.head.x === 5 && b.head.z === -3) &&
          client.survey
            .beds()
            .some((b) => !b.indoor && b.head.x === 1 && b.head.z === 2),
      );
    };
    if (dailyOnly) {
      const command = (command: unknown) =>
        runtime.control({
          request: randomUUID(),
          dimension: client.survey.context().dimension,
          command,
        });
      const mode = (mode: string) => command({ op: "mode", mode, locks: [] });
      dailyStart = Date.now();
      e.stage = "daily-setup";
      await rcon.command("time set day");
      await until(() => !runtime.status().currentOperation);
      for (const zone of state().zones)
        await command({ op: "remove", id: zone.id });
      await rcon.command(`tp ${botName} 0.5 70 0.5 0 0`);
      await rcon.command(`clear ${botName}`);
      e.stage = "herd";
      await rcon.command(
        'summon cow 0.5 70 2.5 {Tags:["herd_trial"],Silent:1b,NoAI:1b}',
      );
      e.stage = "herd-observe";
      await delay(400);
      await body.execute({
        kind: "look",
        target: { x: 0.5, y: 70.85, z: 2.5 },
      });
      const cow = (await body.observe()).perception.entities.find(
        (v) => v.name === "cow" && v.distance < 3,
      );
      if (!cow?.animal) throw Error();
      const herdHealth = async () =>
        Number(
          /([0-9.]+)f$/u.exec(
            (
              await rcon.command(
                "data get entity @e[tag=herd_trial,limit=1] Health",
              )
            ).trim(),
          )?.[1],
        );
      const prefix = process.env.COMPANION_SMOKE_FARM_IMAGE;
      const captureHerd = async (when: string) => {
        if (!prefix) return;
        e.stage = "herd-" + when + "-panel";
        await page
          .locator("#desk")
          .getByRole("button", { name: "観戦", exact: true })
          .click();
        const cam = page.locator("#eyeCam");
        await cam.scrollIntoViewIfNeeded();
        e.stage = "herd-" + when + "-capture";
        await delay(1200);
        await cam
          .locator(".viewport")
          .screenshot({ path: prefix + "-herd-" + when + ".png" });
      };
      const hp = await herdHealth();
      await captureHerd("before");
      e.stage = "herd-health";
      const attempt = await body.execute({ kind: "attack", entityId: cow.id });
      const spared = (await body.observe()).perception.entities.find(
        (v) => v.id === cow.id,
      );
      if (
        !attempt.detail?.includes("動物の保全") ||
        attempt.status !== "failed" ||
        !spared ||
        !(hp > 0) ||
        (await herdHealth()) !== hp
      )
        throw Error();
      e.herdProtected = true;
      await captureHerd("after");
      await rcon.command("tp @e[tag=herd_trial] 12 70 12");
      e.stage = "daily-setup";
      await rcon.command("setblock 1 70 0 crafting_table");
      await rcon.command("setblock 2 70 0 air");
      await rcon.command("setblock 2 70 0 chest");
      for (const [slot, item] of [
        "bread 10",
        "iron_helmet",
        "oak_log 6",
      ].entries())
        await rcon.command(
          "item replace block 2 70 0 container." +
            String(slot) +
            " with minecraft:" +
            item,
        );
      await until(
        () =>
          client.survey.baseChests().some((p) => p.x === 2 && p.z === 0) &&
          !client.survey.context().stock.bread,
      );
      if (prefix) {
        await page.click("#bagToggle");
        await page.waitForSelector("#barSlots button");
        await page
          .locator("#bag")
          .screenshot({ path: prefix + "-empty.png", animations: "disabled" });
        await page.keyboard.press("Escape");
      }
      e.stage = "daily-withdraw";
      await mode("auto");
      await until(
        () =>
          client.survey.live().equipment.includes("iron_helmet") &&
          client.survey.context().stock.bread === 4,
        35000,
      );
      await rcon.command(
        "execute store result score #left fixture if items block 2 70 0 container.* minecraft:bread",
      );
      if ((await readScore(rcon, "#left", "fixture")) !== 6) throw Error();
      e.supplied = true;
      e.stage = "daily-craft";
      await until(() => !!client.survey.context().stock.wooden_pickaxe, 55000);
      if (
        !(await readInventoryCount(
          rcon,
          botName,
          "wooden_pickaxe",
          "#pick",
          "fixture",
        ))
      )
        throw Error();
      e.crafted = true;
      await mode("queue");

      if (prefix) {
        e.stage = "daily-bag";
        await page.click("#bagToggle");
        await page.waitForSelector('#bag [title*="wooden_pickaxe"]');
        await page
          .locator("#bag")
          .screenshot({ path: prefix + "-provision.png" });
        await page.keyboard.press("Escape");
      }
      e.stage = "daily-harvest";
      await until(() => !runtime.status().currentOperation);
      await rcon.command("item replace block 2 70 0 container.2 with air");
      for (const item of ["oak_log", "oak_planks", "stick", "wooden_axe"])
        await rcon.command(`clear ${botName} ${item}`);
      for (const x of [-3, -1]) {
        await rcon.command(`fill ${x} 70 1 ${x} 72 1 birch_log`);
        await rcon.command(`setblock ${x} 73 1 birch_leaves[persistent=true]`);
      }
      await until(
        () =>
          !["oak_log", "oak_planks", "stick", "wooden_axe"].some(
            (item) => client.survey.context().stock[item],
          ),
      );
      const harvestAt = Date.now();
      await mode("auto");
      await until(() => !!client.survey.context().stock.wooden_axe, 55000);
      const collected = store.readOutcomeHistory({
        from: new Date(harvestAt).toISOString(),
        to: new Date(Date.now() + 1).toISOString(),
        limit: 80,
      }).records;
      if (
        !collected.some(
          (o) => o.operation.kind === "dig" && o.status === "successful",
        ) ||
        !(await readInventoryCount(
          rcon,
          botName,
          "wooden_axe",
          "#axe",
          "fixture",
        ))
      )
        throw Error();
      e.gathered = true;
      await mode("queue");
      e.stage = "iron-setup";
      await until(() => !runtime.status().currentOperation);
      await rcon.command(`tp ${botName} 0.5 70 0.5 0 0`);
      await rcon.command("setblock -1 70 0 furnace");
      await rcon.command("fill -1 70 3 1 70 3 iron_ore");
      for (const item of ["cobblestone 3", "stick 4", "coal", "golden_pickaxe"])
        await rcon.command(`give ${botName} ${item}`);
      await until(
        () =>
          client.survey.context().stock.golden_pickaxe === 1 &&
          client.survey.ironSites().length >= 4,
      );
      const ironAt = Date.now();
      e.stage = "iron-mining";
      await mode("auto");
      await until(() => !!state().smelting, 60000);
      e.stage = "iron-smelting";
      await until(() => !!client.survey.context().stock.iron_pickaxe, 75000);
      await mode("queue");
      const ironHistory = store
        .readOutcomeHistory({
          from: new Date(ironAt).toISOString(),
          to: new Date(Date.now() + 1).toISOString(),
          limit: 120,
        })
        .records.filter((o) => o.status === "successful")
        .map((o) => o.operation);
      if (
        !ironHistory.some(
          (o) => o.kind === "craft" && o.item === "stone_pickaxe",
        ) ||
        ironHistory.filter((o) => o.kind === "dig").length < 3 ||
        !ironHistory.some(
          (o) =>
            o.kind === "window_transfer" &&
            o.item === "iron_ingot" &&
            o.count === 3 &&
            o.direction === "window_to_inventory",
        ) ||
        !(await readInventoryCount(
          rcon,
          botName,
          "iron_pickaxe",
          "#iron",
          "fixture",
        ))
      )
        throw Error();
      e.iron = true;
      if (prefix) {
        await page.click("#bagToggle");
        await page.waitForSelector('#bag [title*="iron_pickaxe"]');
        await page.locator("#bag").screenshot({ path: prefix + "-iron.png" });
        await page.keyboard.press("Escape");
      }
      e.stage = "rest";
      await until(() => !runtime.status().currentOperation);
      await makeBedrooms();
      store.save({
        goal: {
          source: "self",
          title: "寝床で眠る",
          successCondition: "睡眠開始を確認する",
        },
      });
      // The common fixture freezes time. Only this case also checks waking up.
      const rule = await rcon.command("gamerule minecraft:advance_time true");
      if (/incorrect|unknown|invalid/i.test(rule))
        await rcon.command("gamerule doDaylightCycle true");
      await rcon.command("time set night");
      await mode("auto");
      await until(
        () =>
          state().rested !== undefined &&
          store.snapshot().goal === null &&
          store
            .readRecentOutcomes()
            .some(
              (o) =>
                o.operation.kind === "sleep" &&
                o.operation.position.x === 5 &&
                o.operation.position.z === -3 &&
                o.status === "successful" &&
                o.bodyEvidence.after.sleeping === true,
            ),
        45000,
      );
      await mode("queue");
      e.rested = true;
      await until(() => client.survey.context().tick < 12000, 12000);
      // Deliberately hostile isolated fixture. No movement command is given to
      // the bot after the new life begins. Read back separation on the server.
      e.stage = "escape-setup";
      await rcon.command("difficulty normal");
      // Keep the new spawnpoint stable while handing control back, even when
      // the test clock changes the day counter.
      await rcon.command("fill 0 70 2 1 70 2 air");
      await rcon.command("fill 4 70 -3 5 70 -3 air");
      await until(() => client.survey.beds().length === 0);
      await rcon.command("time set midnight");
      await rcon.command("fill -35 70 6 12 74 20 air");
      await rcon.command("fill -35 69 6 12 69 20 stone");
      await rcon.command(`spawnpoint ${botName} 0 70 9`);
      for (const z of [8, 10])
        await rcon.command(
          "summon zombie 2.5 70 " +
            String(z) +
            '.5 {PersistenceRequired:1b,Tags:["respawn_test"]}',
        );
      await until(
        () =>
          client.survey.live().entities.filter((e) => e.name === "zombie")
            .length >= 2,
      );
      await mode("auto");
      const deathStart = Date.now();
      await rcon.command(`kill ${botName}`);
      e.stage = "escape-respawn";
      await until(
        () =>
          state().events.some(
            (event) => event.at >= deathStart && event.text.includes("再出現"),
          ),
        15000,
      );
      e.stage = "escape-walk";
      await until(
        () =>
          client.isConnected &&
          client.survey.context().position.x < -10 &&
          store
            .readRecentOutcomes()
            .filter(
              (o) =>
                o.operation.kind === "move_to" &&
                o.status === "successful" &&
                Date.parse(o.observedAt) >= deathStart,
            ).length >= 2,
        20000,
      );
      const final = await readServerPosition(rcon, botName);
      e.escaped = Math.round(Math.hypot(final.x - 0.5, final.z - 9.5));
      if (
        e.escaped < 10 ||
        client.survey.context().health <= 0 ||
        state().events.filter(
          (event) => event.at >= deathStart && event.text.includes("再出現"),
        ).length !== 1
      )
        throw Error();
      await mode("queue");
      if (prefix) {
        await page
          .locator("#desk")
          .getByRole("button", { name: "観戦", exact: true })
          .click();
        await page.waitForTimeout(900);
        await page
          .locator("#overviewCam")
          .screenshot({ path: prefix + "-escape.png" });
      }
      if (e.errors) throw Error();
      e.stage = "done";
      return;
    }
    e.stage = "spectator";
    await verifySpectator(page);
    await page.locator("#canvas").scrollIntoViewIfNeeded();
    e.stage = "live";
    await until(() => e.tiles >= 5 && e.live > 2);
    await page.evaluate(() => window.scrollTo(0, 0));
    e.stage = "cameras";
    const initialFrame = performance.now();
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".camReadout")].every((el) =>
        /3D|CPU/u.test(el.textContent),
      ),
    );
    e.perspectives = await page.locator(".camFeed:visible").count();
    if (e.perspectives !== 3) throw Error();
    e.loadMs = Math.round(performance.now() - initialFrame);
    e.stage = "expanded-views";
    const path = process.env.COMPANION_SMOKE_ROOM_IMAGE;
    await verifyRoomViews(page, rcon, botName, path);
    e.expandedViews = true;
    e.stage = "cameras";
    const high = page.locator("#overviewCam .viewport canvas:last-of-type");
    const bounds = await high.boundingBox();
    if (!bounds) throw Error();
    await high.click({
      position: { x: bounds.width / 2, y: bounds.height / 2 + 50 },
    });
    e.clicked3D = (await page.inputValue("#a")).length > 0;
    if (!e.clicked3D) throw Error();
    await page.click("#manualPoint summary");
    await page.fill("#a", "");
    await page.click("#mainCam .cut3");
    await page.waitForFunction(() =>
      document
        .querySelector("#mainCam .camReadout")
        ?.textContent.includes("断面"),
    );
    await page.click("#mainCam .cut3");
    e.stage = "layers";
    await page.selectOption("#mainCam select", "orbit");
    await delay(350);
    const sample = () =>
      page
        .locator("#mainCam canvas")
        .first()
        .evaluate((el) => (el as HTMLCanvasElement).toDataURL());
    const normal = await sample();
    await page.click("#mainCam .layers");
    const trees = page.getByLabel("葉・草花", { exact: true });
    const buildings = page.getByLabel("建材・柵・扉", { exact: true });
    e.stage = "layer-options";
    await trees.selectOption("1");
    await buildings.selectOption("2");
    await delay(450);
    e.stage = "layer-pixels";
    if (
      (await sample()) === normal ||
      (await trees.inputValue()) !== "1" ||
      (await page.locator(".layers.active").count()) !== 4
    )
      throw Error();
    e.stage = "layer-reset";
    await page.click("#resetLayers");
    if (
      (await buildings.inputValue()) !== "0" ||
      (await trees.inputValue()) !== "0"
    )
      throw Error();
    await page.locator("#layerPanel button").first().click();
    e.stage = "window";
    const [other] = await Promise.all([
      page.context().waitForEvent("page", { timeout: 6500 }),
      page.click("#eyeCam .pop3"),
    ]);
    try {
      other.setDefaultTimeout(6500);
      other.on("pageerror", () => e.errors++);
      await other.waitForSelector("#dashboard:visible");
      if (await other.locator("#token-input").count()) throw Error();
      await other.waitForSelector("#dashboard.detached .popped");
      await other.selectOption("#eyeCam select", "high");
      await other.selectOption("#npcLanguage", "raw");
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLSelectElement>("#npcLanguage")?.value ===
          "raw",
      );
      await page.selectOption("#npcLanguage", "auto");
      e.detached =
        (await other.locator(".camFeed:visible").count()) === 1 &&
        !(await other.isVisible("#takeover")) &&
        !(await other.isVisible("#activity")) &&
        !(await other.isVisible("#eyeCam .widthGrip")) &&
        (await page.inputValue("#eyeCam select")) === "eye";
      if (!e.detached) throw Error();
    } finally {
      await other.close();
    }
    e.stage = "cameras";
    await page.selectOption("#mainCam select", "orbit");
    if ((await page.inputValue("#eyeCam select")) !== "eye") throw Error();
    await page.selectOption("#mainCam select", "back");
    await page.click("#takeover");
    await until(() => state().mode === "manual");
    await page.click("#releasePilot");
    await until(() => state().mode === "queue");
    e.controls = true;
    const start = performance.now(),
      samples = e.live;
    await delay(2400);
    e.requestsPerSecond =
      Math.round(((e.live - samples) * 10000) / (performance.now() - start)) /
      10;
    await page.setViewportSize({ width: 800, height: 900 });
    e.narrow = await page.evaluate(
      () => document.body.scrollWidth <= window.innerWidth,
    );
    await page.setViewportSize({ width: 1520, height: 1020 });
    if (!e.narrow) throw Error();
    e.stage = "panel-width";
    try {
      await verifyPanelWidths(page);
    } catch (error) {
      const line =
        error instanceof Error
          ? /room-layout\.ts:(\d+)/u.exec(error.stack ?? "")?.[1]
          : undefined;
      if (line) e.stage = "panel-width-" + line;
      throw error;
    }
    e.stage = "panel-restore";
    await page.waitForSelector("#mainCam .viewport canvas:first-child:visible");
    await page.click("#scene .panelHead button:last-child");
    await delay(300);
    const tiles = e.tiles;
    await delay(500);
    e.hidden = tiles === e.tiles;
    if (!e.hidden) throw Error();
    await page.click("#layout");
    await page.click("#widgets [data-panel=scene]");
    await page.click("#layout");
    e.stage = "zone";
    await page.fill("#a", "2,70,0");
    await page.selectOption("#zoneType", "supply");
    await page.click("#mark");
    await until(() => state().zones.length === 1);
    e.stage = "design";
    await page.selectOption("#aimMode", "area");
    await page.fill("#a", "0,70,2");
    await page.fill("#b", "1,70,2");
    await page.fill("#project", "作業床");
    await page.click("#fill");
    await page.click("#save");
    await until(() => state().versions.length === 1);
    await page.waitForFunction(() =>
      Boolean((document.getElementById("version") as HTMLSelectElement).value),
    );
    await page.waitForFunction(() =>
      document.getElementById("ledger")?.textContent.includes("oak_log"),
    );
    e.preflight = (await page.locator("#ledger").innerText()).includes(
      "現地一致 0/2",
    );
    if (!e.preflight) throw Error();
    const phase = page.locator("#step");
    await phase.press("Home");
    const empty = !(await page.locator("#bill").innerText()).includes(
      "oak_planks",
    );
    await phase.press("ArrowRight");
    await phase.press("ArrowRight");
    e.phased =
      empty &&
      (await page.locator("#bill").innerText()).includes("要 2") &&
      (await page.locator("#ledger").innerText()).includes(
        "基礎 ・ oak_planks",
      );
    if (!e.phased) throw Error();
    await phase.press("End");
    if (path) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.selectOption("#mainCam select", "orbit");
      const viewport = page.locator("#mainCam .viewport canvas:last-of-type");
      await viewport.dragTo(viewport, {
        sourcePosition: { x: 300, y: 165 },
        targetPosition: { x: 354, y: 131 },
      });
      await viewport.dispatchEvent("wheel", { deltaY: -155 });
      await delay(1200);
      await page.screenshot({ path: path.replace(/\.png$/u, "-before.png") });
    }
    await page.click("#build");
    await page.click("#enqueue");
    e.stage = "construct";
    await until(() => state().jobs[0]?.status === "done", 45000);
    e.stage = "verify";
    await rcon.command("scoreboard players set #built fixture 0");
    for (const x of [0, 1])
      await rcon.command(
        `execute if block ${x} 70 2 minecraft:oak_planks run scoreboard players add #built fixture 1`,
      );
    e.placed = await readScore(rcon, "#built", "fixture");
    e.held = await readInventoryCount(
      rcon,
      botName,
      "oak_planks",
      "#held",
      "fixture",
    );
    await rcon.command(
      "execute store result score #chest fixture if items block 2 70 0 container.* minecraft:oak_log",
    );
    e.chest = await readScore(rcon, "#chest", "fixture");
    if (e.placed !== 2 || e.held !== 2 || e.chest !== 1)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    e.chestDisplay = state().chests[0]?.stock.oak_log ?? -1;
    if (e.chestDisplay !== e.chest) throw Error();
    e.stage = "repair";
    await rcon.command("setblock 0 70 2 air");
    await until(() => client.survey.block({ x: 0, y: 70, z: 2 }) === "air");
    await page.click("#enqueue");
    await until(
      () => state().jobs.length === 2 && state().jobs[0]?.status === "done",
      15000,
    );
    await rcon.command(
      "execute if block 0 70 2 minecraft:oak_planks run scoreboard players add #built fixture 1",
    );
    e.repaired =
      (await readScore(rcon, "#built", "fixture")) === 3 &&
      (await readInventoryCount(
        rcon,
        botName,
        "oak_planks",
        "#held",
        "fixture",
      )) === 1;
    if (!e.repaired) throw Error();
    e.stage = "proposal";
    await rcon.command(
      "item replace block 2 70 0 container.0 with minecraft:oak_log 2",
    );
    await page.click("#chatToggle");
    await page.fill("#text", "施工試験");
    await page.click("#chatToggle");
    if (await page.isVisible("#text")) throw Error();
    await page.click("#chatToggle");
    if ((await page.inputValue("#text")) !== "施工試験") throw Error();
    if (path)
      await page
        .locator("#composer")
        .screenshot({ path: path.replace(/\.png$/u, "-chat.png") });
    await page.click("#send");
    await page.click("#chatToggle");
    await until(() => state().versions.length === 2);
    await page.click("#alerts");
    await page
      .locator("#messages")
      .getByRole("button", { name: "承認", exact: true })
      .waitFor();
    e.proposalHeld = state().jobs.length === 2;
    if (!e.proposalHeld) throw Error();
    await page.click("#orderOptions summary");
    await page.selectOption("#when", "stock");
    await page.fill("#item", "dirt");
    await page.fill("#amount", "1");
    page.once("dialog", (dialog) => void dialog.accept());
    await page
      .getByRole("button", { name: "条件を付けて予約", exact: true })
      .click();
    await until(() => state().jobs.length === 3);
    await delay(2100);
    e.stockHeld =
      state().jobs[0]?.status === "queued" &&
      state().jobs[0]?.schedule.when === "stock" &&
      client.survey.block({ x: -2, y: 70, z: -1 }) === "air";
    if (!e.stockHeld) throw Error();
    await rcon.command(`give ${botName} dirt 1`);
    await page.selectOption("#when", "now");
    e.stage = "arch";
    await until(
      () => state().jobs.length === 3 && state().jobs[0]?.status === "done",
      50000,
    );
    await rcon.command("scoreboard players set #arch fixture 0");
    for (const y of [70, 71, 72])
      for (const z of [-1, 0, 1]) {
        const name = z === 0 && y !== 72 ? "air" : "oak_planks";
        await rcon.command(
          `execute if block -2 ${y} ${z} minecraft:${name} run scoreboard players add #arch fixture 1`,
        );
      }
    e.arch = await readScore(rcon, "#arch", "fixture");
    if (e.arch !== 9) throw Error();
    const surface = client.survey.terrain(
      new URLSearchParams("x=-16&z=0&cut=6"),
    );
    if (!surface || !("openings" in surface)) throw Error();
    e.opening = surface.openings.some(
      ([x, y, z, name]) =>
        x === -2 && z === 0 && y === 69 && name === "grass_block",
    );
    if (!e.opening) throw Error();
    e.stage = "stop";
    await page.click("#stop");
    await until(() => store.snapshot().stopped);
    e.stage = "map";
    await page.selectOption("#aimMode", "point");
    // Wait for a new tile in the current viewport. Earlier requests may
    // predate the map leaving the screen and losing its selection targets.
    const centerTile = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        r.ok() &&
        url.pathname === "/api/terrain" &&
        url.searchParams.get("x") === "0" &&
        url.searchParams.get("z") === "0"
      );
    });
    await page.locator("#canvas").scrollIntoViewIfNeeded();
    await centerTile;
    await page.selectOption("#camera", "top");
    await delay(400);
    const box = await page.locator("#canvas").boundingBox();
    if (!box) throw Error();
    await page.click("#canvas", {
      position: { x: box.width / 2 + 135, y: box.height / 2 },
    });
    e.browserPicked = (await page.inputValue("#a")) === "9,70,0";
    if (!e.browserPicked) {
      e.stage = (await page.inputValue("#a"))
        ? "map-coordinate"
        : "map-unavailable";
      throw Error();
    }
    await page.selectOption("#camera", "follow");
    await page.click("#alerts");
    await page.click("#go");
    await until(() => state().jobs.length === 4);
    await delay(4300);
    e.stopHeld =
      store.snapshot().stopped &&
      (await readServerPosition(rcon, botName)).x < 4;
    if (!e.stopHeld) throw Error();
    if (path) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await delay(1300);
      await page.screenshot({ path });
      const main = page.locator("#mainCam");
      await main.screenshot({ path: path.replace(/\.png$/u, "-solid.png") });
      await page.click("#mainCam .layers");
      await trees.selectOption("2");
      await buildings.selectOption("1");
      await page.locator("#layerPanel button").first().click();
      await delay(650);
      await main.screenshot({ path: path.replace(/\.png$/u, "-layers.png") });
      await page.click("#mainCam .layers");
      await page.click("#resetLayers");
      await page.locator("#layerPanel button").first().click();
    }
    e.stage = "activity";
    await page
      .getByText("永続停止中", { exact: true })
      .and(page.locator("#nowVerb"))
      .waitFor();
    await page.locator("#actBars button:enabled").first().click();
    await page.waitForSelector("#dashboard.past #nowLabel");
    if (!actionFrame) throw Error();
    // The live bot remains stopped while reviewing an actual recorded operation.
    await page.locator("#scrub").evaluate((slider, at) => {
      (slider as HTMLInputElement).value = String(at);
      slider.dispatchEvent(new Event("input"));
    }, actionFrame.at);
    await page.click("#expandActivity");
    await page.waitForSelector("#actSteps .running");
    e.activityReplay =
      (await page.locator("#actGoal").textContent()) === actionFrame.goal &&
      !actionFrame.goal.startsWith("提案 #") &&
      (await page.locator("#nowLabel").innerText()).includes("再現") &&
      (await page.locator("#nowTime").innerText()).includes("経過") &&
      (await page.locator("#actBars button").count()) === 12 &&
      (await page.locator("#nowVerb").innerText()) !== "永続停止中" &&
      store.snapshot().stopped;
    if (!e.activityReplay) throw Error();
    if (path) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await delay(500);
      await page.screenshot({ path: path.replace(/\.png$/u, "-activity.png") });
    }
    await page.click("#returnLive");
    await page.waitForSelector("#nowVerb:text-is('永続停止中')");
    e.stage = "review";
    await page.click("#back30");
    await page.waitForSelector("#dashboard.past .camBadge");
    await page.waitForFunction(() =>
      document
        .querySelector("#mainCam .camBadge")
        ?.textContent.includes("REPLAY"),
    );
    e.replayLocked =
      !(await page.isVisible("#go")) &&
      !(await page.isVisible("#takeover")) &&
      (await page.isVisible("#liveStop"));
    if (!e.replayLocked) throw Error();
    await page.selectOption("#npcLanguage", "raw");
    await page.selectOption("#npcLanguage", "auto");
    const beforeReplay = Number(await page.inputValue("#scrub"));
    await page.selectOption("#rate", "5");
    await page.click("#playback");
    await delay(500);
    await page.click("#playback");
    e.replayDelta = Number(await page.inputValue("#scrub")) - beforeReplay;
    if (e.replayDelta <= 0) throw Error();
    await page.click("#returnLive");
    await page.waitForFunction(() =>
      document
        .querySelector("#mainCam .camBadge")
        ?.textContent.includes("LIVE"),
    );
    await page.selectOption("#eventType", "結果");
    await page.locator("#eventList button").first().click();
    e.stage = "trace";
    const chain = page.locator("#chain");
    await chain.getByRole("button", { name: "送信コンテキスト" }).click();
    const expanded = page.locator("#traceDetail details[open]");
    if (!(await expanded.innerText()).includes("施工試験")) throw Error();
    await chain.getByRole("button", { name: "明示された根拠" }).click();
    if (!(await expanded.innerText()).includes("中央を空ける")) throw Error();
    await chain.getByRole("button", { name: "所持品の差分" }).click();
    const detail = await page.locator("#traceDetail").textContent();
    // Item updates can arrive after block confirmation. Compare the panel with
    // both recorded observations, then use the server readback for the build.
    const resultId = await page
      .locator("#eventList .selected")
      .getAttribute("data-event");
    const result = recorder.read("?event=" + String(resultId));
    if (!result || !("chain" in result)) throw Error();
    const observed = result.chain[0]?.data as {
      inventoryBefore: [string, number][];
      inventoryAfter: [string, number][];
    };
    const count = (items: [string, number][]) =>
      items.reduce(
        (sum, [name, n]) => sum + (name === "oak_planks" ? n : 0),
        0,
      );
    const delta = JSON.parse(
      await expanded.locator("pre").innerText(),
    ) as Record<string, number>;
    e.traceChecks = {
      deltaMatches:
        (delta.oak_planks ?? 0) ===
        count(observed.inventoryAfter) - count(observed.inventoryBefore),
      beforeAndAfter:
        !!detail?.includes("inventoryAfter") &&
        detail.includes("inventoryBefore"),
      accepted: !!detail?.includes("受付 #"),
      chosen: !!detail?.includes("操作選択"),
      decision: !!detail?.includes("相談 判断"),
      sent: !!detail?.includes("相談 入力"),
      oneRequest: agent.status().requests === 1,
    };
    e.linkedProposal = Object.values(e.traceChecks).every(Boolean);
    if (!e.linkedProposal) throw Error();
    await page.selectOption("#eventType", "");
    e.stage = "reserve";
    const predecessor = state().jobs[0]?.id;
    if (!predecessor) throw Error();
    await page.click("#zones button");
    await until(() => state().zones.length === 0);
    await rcon.command("setblock 11 70 1 oak_log");
    await page.selectOption("#aimMode", "area");
    await page.fill("#a", "11,70,1");
    await page.fill("#b", "");
    await page.selectOption("#zoneType", "source");
    page.once("dialog", (dialog) => void dialog.accept());
    await page.click("#mark");
    await until(() => state().zones[0]?.kind === "source");
    await page.click("#newPlan");
    await page.fill("#project", "通路");
    await page.fill("#a", "10,70,-1");
    await page.fill("#b", "12,70,-1");
    await page.click("#fill");
    await page.click("#save");
    await until(() => state().versions.length === 3);
    await page.waitForFunction(
      (id) =>
        Number(
          (document.getElementById("version") as HTMLSelectElement).value,
        ) === id,
      state().versions[0]?.id,
    );
    await page.click("#build");
    await page.selectOption("#when", "after");
    await page.fill("#condition", String(predecessor));
    await page.click("#enqueue");
    await until(() => state().jobs.length === 5);
    if (!store.snapshot().stopped || state().jobs[0]?.triggered) throw Error();
    e.stage = "resume";
    page.once("dialog", (dialog) => void dialog.accept());
    await page.click("#resume");
    await until(() => !store.snapshot().stopped);
    await page.close();
    e.stage = "closed";
    await until(
      () => state().jobs.find((j) => j.id === predecessor)?.status === "done",
      30000,
    );
    const p = await readServerPosition(rcon, botName);
    e.arrived = Math.hypot(p.x - 9.5, p.z - 0.5) < 1.5;
    if (!e.arrived || e.errors) throw Error();
    e.stage = "source";
    await until(() => state().jobs[0]?.status === "done", 45000);
    await rcon.command("scoreboard players set #harvest fixture 0");
    await rcon.command(
      "execute if block 11 70 1 air run scoreboard players set #harvest fixture 1",
    );
    e.harvested = (await readScore(rcon, "#harvest", "fixture")) === 1;
    await rcon.command("scoreboard players set #path fixture 0");
    for (const x of [10, 11, 12])
      await rcon.command(
        `execute if block ${x} 70 -1 oak_planks run scoreboard players add #path fixture 1`,
      );
    e.dependentBuild = await readScore(rcon, "#path", "fixture");
    e.finalStock = await readInventoryCount(
      rcon,
      botName,
      "oak_planks",
      "#held",
      "fixture",
    );
    if (!e.harvested || e.dependentBuild !== 3 || e.finalStock !== 3)
      throw new SmokeError("SERVER_READBACK_MISMATCH");
    const history = recorder.read("?at=0");
    if (
      !history ||
      !("sample" in history) ||
      history.gap ||
      !history.parts?.length ||
      history.last <= history.first ||
      e.errors
    )
      throw Error();
    e.history = true;
    e.historyBytes = history.bytes;
    e.captureMs = (history.sample as { captureMs: number }).captureMs;
    e.stage = "reopen";
    const second = await browser.newPage({
      viewport: { width: 1520, height: 1020 },
    });
    second.setDefaultTimeout(7800);
    second.on("pageerror", () => e.errors++);
    await second.goto(root);
    await second.waitForSelector("#dashboard:visible");
    if (await second.locator("#token-input").count()) throw Error();
    await second.locator("#desk").getByRole("button", { name: "分析" }).click();
    await second.waitForSelector("#eventList button");
    const modes = [
      ["観戦", "#eyeCam"],
      ["指令", "#orders"],
      ["協業", "#chat"],
      ["建築", "#design"],
      ["分析", "#chain"],
      ["リプレイ", "#dashboard.past"],
    ];
    e.presetCount = 0;
    for (const [mode, selector] of modes) {
      if (!mode || !selector) throw Error();
      await second
        .locator("#desk")
        .getByRole("button", { name: mode, exact: true })
        .click();
      await second.waitForSelector(selector);
      e.presetCount++;
    }
    await second.click("#returnLive");
    e.stage = "pilot-position";
    await rcon.command(`tp ${botName} 0.5 70 0.5 0 0`);
    await until(() => Math.abs(client.survey.live().position.x - 0.5) < 0.1);
    const startPoint = await readServerPosition(rcon, botName);
    e.stage = "pilot-ready";
    await second.waitForSelector("#takeover:enabled");
    e.stage = "pilot-mode";
    await second.click("#takeover");
    await until(() => state().mode === "manual");
    e.stage = "pilot-move";
    await second.click('#pilotPad [data-move="forward"]');
    await until(
      () =>
        state().jobs[0]?.intent.kind === "control" &&
        state().jobs[0]?.status === "done",
    );
    const endPoint = await readServerPosition(rcon, botName);
    e.pilotDistance =
      Math.round(
        Math.hypot(endPoint.x - startPoint.x, endPoint.z - startPoint.z) * 100,
      ) / 100;
    if (e.pilotDistance < 0.1) throw Error();
    e.stage = "pilot-return";
    await second.click("#releasePilot");
    await until(() => state().mode === "queue");
    e.stage = "farm-setup";
    await rcon.command(`tp ${botName} 0.5 70 0.5 0 0`);
    await rcon.command("setblock 1 69 1 dirt");
    await rcon.command("setblock 2 69 1 water");
    await rcon.command("setblock 1 70 1 air");
    // Force the first irrigated plot to need clearing on the translated server too.
    await rcon.command("setblock -1 69 -1 dirt");
    await rcon.command("setblock -1 70 -1 short_grass");
    await rcon.command(`give ${botName} wooden_hoe 1`);
    await rcon.command(`give ${botName} wheat_seeds 4`);
    await until(() => Math.abs(client.survey.live().position.z - 0.5) < 0.1);
    const wheat = () =>
      readInventoryCount(rcon, botName, "wheat", "#wheat", "fixture");
    const beforeWheat = await wheat();
    e.stage = "farm-chat";
    await second.click("#chatToggle");
    await second.fill("#text", "小麦を1株育てて収穫して植え直して");
    await second.check("#consult");
    await second.click("#send");
    await second.click("#chatToggle");
    await until(() => state().jobs[0]?.intent.kind === "farm");
    const farmId = state().jobs[0]?.id;
    if (!farmId) throw Error();
    const cropJob = () => state().jobs.find((j) => j.id === farmId);
    e.stage = "farm-grow";
    await until(() => cropJob()?.field?.stage === "grow", 35000);
    const soil = cropJob()?.field?.plots[0];
    if (!soil) throw Error();
    if (soil.x !== -1 || soil.z !== -1) throw Error();
    const plant = [soil.x, soil.y + 1, soil.z].join(" ");
    const checkPlant = async () => {
      await rcon.command("scoreboard players set #farm fixture 0");
      await rcon.command(
        `execute if block ${soil.x} ${soil.y} ${soil.z} minecraft:farmland if block ${plant} minecraft:wheat run scoreboard players set #farm fixture 1`,
      );
      if ((await readScore(rcon, "#farm", "fixture")) !== 1) throw Error();
    };
    await checkPlant();
    await second
      .locator("#desk")
      .getByRole("button", { name: "指令", exact: true })
      .click();
    const sampleJob = async (
      label: string,
      stage: string,
      id: number = farmId,
    ) => {
      const row = second.locator("#job" + String(id));
      await row.getByText(stage, { exact: false }).first().waitFor();
      const prefix = process.env.COMPANION_SMOKE_FARM_IMAGE;
      if (prefix) await row.screenshot({ path: prefix + "-" + label + ".png" });
    };
    await sampleJob("growing", "成長待ち");
    e.stage = "farm-other";
    await runtime.receiveChat(owner, "その場で周りを見回して");
    await until(
      () =>
        state().jobs[0]?.intent.kind === "explore" &&
        state().jobs[0]?.status === "done",
    );
    if (cropJob()?.status === "done") throw Error();
    e.concurrentJob = true;
    e.stage = "farm-fertilizer";
    const crop = { ...soil, y: soil.y + 1 };
    const age = client.survey.cropAge(crop);
    if (age === null || age >= 7) throw Error();
    await rcon.command(`give ${botName} bone 1`);
    await until(
      () =>
        store
          .readRecentOutcomes()
          .some(
            (o) =>
              o.operation.kind === "use" &&
              o.operation.target.kind === "block" &&
              o.operation.target.position.y === crop.y &&
              o.status === "successful",
          ) && (client.survey.cropAge(crop) ?? -1) > age,
      32000,
    );
    if (
      (await readInventoryCount(
        rcon,
        botName,
        "bone_meal",
        "#meal",
        "fixture",
      )) >= 3
    )
      throw Error();
    e.fertilized = true;
    e.stage = "farm-yield";
    // Only accelerate maturation. The bot has to harvest, collect and sow again.
    if ((client.survey.cropAge(crop) ?? -1) < 7)
      await rcon.command(`setblock ${plant} wheat[age=7]`);
    await until(() => cropJob()?.status === "done", 45000);
    await checkPlant();
    if (
      (await wheat()) <= beforeWheat ||
      cropJob()?.field?.harvested.length !== 1
    )
      throw Error();
    await sampleJob("replanted", "収穫物と植え直しを確認");
    e.cultivated = true;
    e.stage = "mission-order";
    // Future jobs exercise editing without sending another body action.
    await second.selectOption("#action", "farm");
    await second.click("#manualPoint summary");
    await second.fill("#a", "");
    await second.click("#orderOptions summary");
    await second.selectOption("#when", "event");
    await second.selectOption("#event", "rain");
    await second.selectOption("#finishCrop", "replant");
    await second.check("#storeCrop");
    const ids: number[] = [];
    for (const n of [2, 3]) {
      await second.fill("#plants", String(n));
      await second.click("#enqueue");
      await until(() => {
        const i = state().jobs[0]?.intent;
        return i?.kind === "farm" && i.store && i.count === n;
      });
      const latest = state().jobs[0];
      if (!latest) throw Error();
      ids.push(latest.id);
    }
    const [firstJob, lastJob] = ids;
    if (!firstJob || !lastJob) throw Error();
    const nodes = second.locator("#queue .planNode");
    await nodes.nth(1).waitFor();
    await nodes.nth(1).locator(".grip").dragTo(nodes.nth(0));
    await until(() => state().jobs.find((j) => j.id === lastJob)?.rank === 1);
    await second
      .getByRole("button", {
        name: "#" + String(lastJob) + " を下へ",
        exact: true,
      })
      .press("Enter");
    await until(() => state().jobs.find((j) => j.id === firstJob)?.rank === 1);
    const editor = second.locator("#editJob" + String(lastJob));
    await editor.locator("summary").click();
    await editor.getByText("この中へ挿入").click();
    await until(
      () => state().jobs.find((j) => j.id === lastJob)?.parent === firstJob,
    );
    await editor.getByText("独立させる").click();
    await until(() => !state().jobs.find((j) => j.id === lastJob)?.parent);
    for (const id of ids)
      await runtime.receiveChat(owner, "#" + String(id) + "を中止");
    if (
      state()
        .jobs.filter((j) => ids.includes(j.id))
        .some((j) => j.status !== "cancelled")
    )
      throw Error();
    e.stage = "mission-answer";
    await runtime.receiveChat(owner, "ビートルートを植えて");
    await until(() => state().jobs[0]?.status === "waiting");
    const pendingJob = state().jobs[0];
    const question = state().messages.find(
      (m) => m.job === pendingJob?.id && !m.resolved && m.topic === "question",
    );
    if (
      !pendingJob ||
      !question ||
      !pendingJob.phase.includes("beetroot_seeds")
    )
      throw Error();
    const replyBox = second.locator("#answer" + String(pendingJob.id));
    await second.locator("#jump" + String(pendingJob.id)).press("Enter");
    if (!(await replyBox.evaluate((el) => el === document.activeElement)))
      throw Error();
    await replyBox.getByRole("button", { name: "返信する" }).click();
    if (
      !(await second.locator("#replyTo").innerText()).includes(
        "#" + String(question.id),
      ) ||
      state().jobs[0]?.status !== "waiting"
    )
      throw Error();
    await second.click("#replyTo button");
    await second.selectOption("#toTopic", "general");
    await second.click("#closeChat");
    await rcon.command(`give ${botName} beetroot_seeds 3`);
    await until(
      () => Boolean(client.survey.context().stock.beetroot_seeds),
      7000,
      true,
    );
    await replyBox
      .getByRole("button", { name: "再確認して再開" })
      .press("Enter");
    await until(
      () => state().messages.some((m) => m.id === question.id && m.resolved),
      7000,
      true,
    );
    await until(() => state().jobs[0]?.status === "done", 30000);
    if (
      state().jobs[0]?.id !== pendingJob.id ||
      !state().messages.find((m) => m.id === question.id)?.resolved ||
      state().jobs[0]?.field?.sown.length !== 1
    )
      throw Error();
    await replyBox.waitFor({ state: "detached" });
    e.stage = "sleep-day";
    await rcon.command("time set noon");
    await makeBedrooms();
    await second.click("#chatToggle");
    await second.fill("#text", "夜になったらベッドで寝て");
    await second.check("#consult");
    await second.click("#send");
    await until(
      () =>
        state().jobs[0]?.intent.kind === "sleep" &&
        state().jobs[0]?.phase.includes("夜か雷雨") === true,
    );
    await second.click("#chatToggle");
    const sleepId = state().jobs[0]?.id;
    if (!sleepId) throw Error();
    await sampleJob("sleep-wait", "夜か雷雨", sleepId);
    e.stage = "sleep-night";
    await rcon.command("time set night");
    await until(() => state().jobs[0]?.status === "done", 35000);
    if (
      !store
        .readRecentOutcomes()
        .some(
          (o) =>
            o.operation.kind === "sleep" &&
            o.operation.position.x === 5 &&
            o.operation.position.z === -3 &&
            o.status === "successful" &&
            o.bodyEvidence.after.sleeping === true,
        )
    )
      throw Error();
    await sampleJob("slept", "就寝を確認", sleepId);
    e.slept = true;
    await second.close();
    if (e.errors) throw Error();
    e.tileMaxMs = Math.round(maxMs * 100) / 100;
    e.stage = "done";
  } finally {
    if (dailyStart) {
      e.dailyOps = store
        .readOutcomeHistory({
          from: new Date(dailyStart).toISOString(),
          to: new Date(Date.now() + 1).toISOString(),
          limit: 90,
        })
        .records.map(
          (o) =>
            o.operation.kind +
            (o.operation.kind === "craft" ? "/" + o.operation.item : "") +
            "/" +
            o.status +
            ("/" + (o.bodyEvidence.reasonCode ?? "")),
        );
      if (client.isConnected) {
        const live = client.survey.live();
        e.dailyReadback = [
          live.stock.bread ?? 0,
          Number(live.equipment.includes("iron_helmet")),
          live.stock.iron_helmet ?? 0,
          live.stock.oak_log ?? 0,
          live.stock.wooden_pickaxe ?? 0,
          live.stock.wooden_axe ?? 0,
          live.stock.stick ?? 0,
          live.stock.birch_planks ?? 0,
          live.stock.oak_planks ?? 0,
          Math.round(Math.hypot(live.position.x - 1.5, live.position.z - 0.5)),
        ];
      }
    }
    e.recent = store
      .readRecentOutcomes()
      .slice(0, 14)
      .map((r) => r.operation.kind + "/" + r.status);
    const last = store.snapshot().lastOutcome;
    e.status = last?.status ?? "none";
    e.operation = last?.operation.kind ?? "none";
    if (last?.bodyEvidence?.reasonCode)
      e.lastReason = last.bodyEvidence.reasonCode;
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.job = job?.status ?? "none";
    e.phase = job?.phase ?? "none";
    await browser.close();
    await runtime.shutdown();
    await server.close();
    store.close();
  }
}
