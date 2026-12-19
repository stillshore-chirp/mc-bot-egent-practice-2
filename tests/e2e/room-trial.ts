import {
  CompanionAgent,
  type CompanionResponsesClient,
} from "../../src/player/agent.js";
import { Recorder } from "../../src/dashboard/recorder.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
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
  recent?: string[];
  perspectives?: number;
  history?: boolean;
  replayLocked?: boolean;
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
) {
  const executablePath = process.env.COMPANION_SMOKE_CHROME;
  if (!executablePath) throw new SmokeError("ISOLATED_SETUP_FAILED");
  await rcon.command("fill -13 69 -13 13 69 13 grass_block");
  await rcon.command("fill -10 69 -8 -6 69 7 water");
  await rcon.command("fill -6 70 -9 5 71 -6 stone_bricks");
  await rcon.command("fill -6 72 -9 5 72 -6 moss_block");
  await rcon.command("fill 6 70 4 7 72 5 oak_log");
  await rcon.command("fill 5 73 3 8 74 6 oak_leaves[persistent=true]");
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
  const authToken = randomUUID();
  let maxMs = 0;
  const server = new DashboardHttpServer({
    host: "127.0.0.1",
    port: 0,
    authToken,
    recording: {
      recorder,
      status: () => ({
        ...runtime.status(),
        work: store.work(),
        plan: store.snapshot().plan,
        mission: room.progress(),
      }),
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
  try {
    await server.start();
    await runtime.start();
    const root = `http://127.0.0.1:${server.address()?.port ?? 0}`;
    const page = await browser.newPage({
      viewport: { width: 1520, height: 1020 },
    });
    page.setDefaultTimeout(7500);
    page.on("pageerror", () => e.errors++);
    page.on("response", (r) => {
      if (r.ok() && r.url().endsWith("/api/live")) e.live++;
      if (r.ok() && r.url().includes("/api/terrain?")) e.tiles++;
    });
    const state = () => roomSchema.parse(store.readRoom());
    async function until(fn: () => boolean, ms = 7000) {
      const end = Date.now() + ms;
      while (!fn()) {
        if (Date.now() > end || state().jobs[0]?.status === "waiting")
          throw Error();
        await delay(200);
      }
    }
    e.stage = "login";
    await page.goto(root);
    await page
      .waitForResponse((r) => r.status() === 401, { timeout: 1600 })
      .catch(() => undefined);
    await page.fill("#token-input", authToken);
    await page.click("#auth-form button");
    e.stage = "live";
    await until(() => e.tiles >= 5 && e.live > 2);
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
    const high = page.locator("#overviewCam .viewport canvas:last-of-type");
    const bounds = await high.boundingBox();
    if (!bounds) throw Error();
    await high.click({
      position: { x: bounds.width / 2, y: bounds.height / 2 + 50 },
    });
    e.clicked3D = (await page.inputValue("#a")).length > 0;
    if (!e.clicked3D) throw Error();
    await page.fill("#a", "");
    await page.click("#mainCam .cut3");
    await page.waitForFunction(() =>
      document
        .querySelector("#mainCam .camReadout")
        ?.textContent.includes("断面"),
    );
    await page.click("#mainCam .cut3");
    e.stage = "window";
    const [other] = await Promise.all([
      page.context().waitForEvent("page", { timeout: 6500 }),
      page.click("#eyeCam .pop3"),
    ]);
    try {
      other.setDefaultTimeout(6500);
      other.on("pageerror", () => e.errors++);
      await other.waitForSelector("#auth-panel");
      await other.fill("#token-input", authToken);
      await other.click("#auth-form button");
      await other.waitForSelector("#dashboard.detached .popped");
      await other.selectOption("#eyeCam select", "high");
      e.detached =
        (await other.locator(".camFeed:visible").count()) === 1 &&
        !(await other.isVisible("#takeover")) &&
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
    await page.click("#scene .panelHead button:last-child");
    await delay(300);
    const tiles = e.tiles;
    await delay(500);
    e.hidden = tiles === e.tiles;
    if (!e.hidden) throw Error();
    await page.click("#layout");
    await page.click("#widgets button:first-child");
    await page.click("#layout");
    e.stage = "zone";
    await page.fill("#a", "2,70,0");
    await page.selectOption("#zoneType", "supply");
    await page.click("#mark");
    await until(() => state().zones.length === 1);
    e.stage = "design";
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
    const path = process.env.COMPANION_SMOKE_ROOM_IMAGE;
    if (path) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.selectOption("#mainCam select", "orbit");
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
    await page.fill("#text", "施工試験");
    await page.click("#send");
    await until(() => state().versions.length === 2);
    await page.click("#alerts");
    await page.getByRole("button", { name: "承認", exact: true }).waitFor();
    e.proposalHeld = state().jobs.length === 2;
    if (!e.proposalHeld) throw Error();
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
    await page.selectOption("#camera", "top");
    await delay(400);
    const box = await page.locator("#canvas").boundingBox();
    if (!box) throw Error();
    await page.click("#canvas", {
      position: { x: box.width / 2 + 135, y: box.height / 2 },
    });
    e.browserPicked = (await page.inputValue("#a")) === "9,70,0";
    if (!e.browserPicked) throw Error();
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
    }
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
    await second
      .waitForResponse((r) => r.status() === 401, { timeout: 1300 })
      .catch(() => undefined);
    await second.fill("#token-input", authToken);
    await second.click("#auth-form button");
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
    await second.close();
    if (e.errors) throw Error();
    e.tileMaxMs = Math.round(maxMs * 100) / 100;
    e.stage = "done";
  } finally {
    e.recent = store
      .readRecentOutcomes()
      .slice(0, 14)
      .map((r) => r.operation.kind + "/" + r.status);
    const last = store.snapshot().lastOutcome;
    e.status = last?.status ?? "none";
    e.operation = last?.operation.kind ?? "none";
    const job = roomSchema.parse(store.readRoom()).jobs[0];
    e.job = job?.status ?? "none";
    e.phase = job?.phase ?? "none";
    await browser.close();
    await runtime.shutdown();
    await server.close();
    store.close();
  }
}
