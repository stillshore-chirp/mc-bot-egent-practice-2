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
  const room = new ControlRoom(store, client.survey, {
    // A deterministic suggestion exercises the approval boundary without a provider.
    async consult() {
      const span = (from: number, to: number, y: number, end: number) => ({
        a: { x: -2, y, z: from },
        b: { x: -2, y: end, z: to },
        stage: "shell" as const,
        item: "oak_planks",
        hollow: false,
      });
      return {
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
    },
    status() {
      return {
        requests: 0,
        errors: 0,
        usageResponses: 0,
        missingUsageRequests: 0,
        inputTokens: null,
        outputTokens: null,
        cachedInputTokens: null,
        lastErrorCode: null,
      };
    },
  });
  client.excluded = (p, dim) => room.excludes(p, dim);
  const runtime = new CompanionRuntime({
    ownerUsername: owner,
    body,
    store,
    room,
    agent: {
      async decide() {
        throw Error();
      },
    },
    say: async () => undefined,
  });
  const authToken = randomUUID();
  let maxMs = 0;
  const server = new DashboardHttpServer({
    host: "127.0.0.1",
    port: 0,
    authToken,
    survey: {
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
      await page.screenshot({ path });
    }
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
