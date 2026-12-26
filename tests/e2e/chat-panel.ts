// Synthetic room only. Intercept every request, including writes.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import process from "node:process";
import console from "node:console";
import { renderDashboardPage } from "../../src/dashboard/page.js";

const tag = process.argv[2] ?? "after";
assert.match(tag, /^[a-z0-9-]+$/u);
const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
  args: ["--mute-audio"],
});
try {
  for (const [width, height] of [
    [1366, 900],
    [375, 740],
    [320, 568],
    [820, 650],
  ] as const) {
    const page = await browser.newPage({
      viewport: { width, height },
      timezoneId: "Asia/Tokyo",
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const now = Date.parse("2026-06-01T06:30:00Z");
    type Line = [string, string, Record<string, unknown>?];
    const lines: Line[] = [
      ["owner", "小麦畑の様子はどう？"],
      ["bot", "東側の畑で小麦が育っています。", { thread: 1 }],
      [
        "system",
        "木材を届けるには、供給元の指定が必要です。",
        { job: 12, topic: "question" },
      ],
      [
        "bot",
        "チェストの場所を地図で指定できます。",
        { thread: 3, topic: "question" },
      ],
      ["owner", "川の向こうも見に行ける？"],
      [
        "bot",
        "橋を渡って、対岸の森まで行ってみますか？",
        { thread: 5, topic: "question", draft: true },
      ],
      ["owner", "畑の近くに何がある？"],
      ["bot", "水路の先にシラカバの林が見えます。", { thread: 7, read: false }],
    ];
    const messages: ({ id: number; recheckedAt?: number } & Record<
      string,
      unknown
    >)[] = lines
      .map(([from, text, opt], i) => ({
        from,
        text,
        id: i + 1,
        read: true,
        topic: "general",
        at: now + i * 60000,
        thread: null,
        ...opt,
      }))
      .reverse();
    const jobs = [
      {
        id: 12,
        title: "木材を届ける",
        phase: "oak_log が不足。保管庫・採取範囲を指定してください。",
        priority: 50,
        intent: { kind: "supply", item: "oak_log", count: 8 },
        status: "waiting",
        schedule: { when: "now" },
      },
    ];
    const state = {
      messages,
      jobs,
      events: [],
      chests: [],
      versions: [],
      locks: [],
      changes: [],
      zones: [],
      mode: "auto",
    };
    let revision = 1,
      fail = false;
    const busy = false;
    interface Command {
      op: string;
      action?: string;
      id?: number;
      thread?: number;
      consult?: boolean;
    }
    const commands: Command[] = [];
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      const json = (data: unknown) => route.fulfill({ json: data });
      switch (url.pathname) {
        case "/":
          return route.fulfill({
            contentType: "text/html",
            body: renderDashboardPage("sample", true),
          });
        case "/api/snapshot":
          return json({
            runtime: { running: true, currentOperation: null },
            memories: [],
          });
        case "/api/live":
          return json({
            position: { x: 0, y: 64, z: 0 },
            dimension: "overworld",
            entities: [],
            equipment: [],
            stock: {},
            at: now,
          });
        case "/api/room":
          return json({
            revision,
            busy,
            allocations: [],
            state:
              Number(url.searchParams.get("since")) === revision
                ? undefined
                : state,
          });
        case "/api/control": {
          const { command } = req.postDataJSON() as { command: Command };
          commands.push(command);
          if (fail) return route.fulfill({ status: 503 });
          revision++;
          if (command.op === "post")
            messages.unshift({
              ...command,
              from: "owner",
              read: true,
              id: (messages[0]?.id ?? 0) + 1,
              at: now + 600000,
            });

          return json({});
        }
        default:
          return route.abort();
      }
    });
    await page.goto("http://localhost/");
    await page.click("#chatToggle");
    await page.waitForFunction(
      () => document.querySelector("#inbox")?.childElementCount,
    );
    await page.waitForFunction(
      () => !document.querySelector("#postStatus")?.textContent,
    );
    const panel = page.locator("#composer");
    const shot = async (name: string) =>
      panel.screenshot({
        path: "/tmp/chat-" + tag + "-" + String(width) + name + ".png",
      });
    await shot("");
    console.log(
      "check",
      width,
      await panel.evaluate((e) => [
        e.clientWidth,
        e.scrollWidth,
        e.clientHeight,
        e.scrollHeight,
      ]),
      errors,
    );
    assert.deepEqual(errors, []);
    if (tag !== "before") {
      const ids = () =>
        page
          .locator("#inbox article")
          .evaluateAll((rows) =>
            rows.map((row) => Number(row.getAttribute("data-message"))),
          );
      const original = await ids();
      assert.ok(original.length > 3);
      assert.deepEqual(
        original,
        original.toSorted((a, b) => a - b),
      );
      const write = page.locator("#text");
      await write.fill("下書き");
      await page.click("#closeChat");
      await page.click("#chatToggle");
      assert.equal(await write.inputValue(), "下書き");
      await page
        .locator('#inbox [data-message="8"]')
        .getByText("返信", { exact: true })
        .click();
      assert.match(await page.innerText("#replyTo"), /シラカバ/);
      assert.deepEqual(await ids(), [7, 8]);
      await write.fill("林までの距離を教えて");
      fail = true;
      await page.click("#send");
      await page.waitForSelector("#postStatus:not(:empty)");
      await page.waitForFunction(() =>
        document.querySelector("#postStatus")?.textContent.includes("再送"),
      );
      assert.equal(await write.inputValue(), "林までの距離を教えて");
      fail = false;
      await write.press("Control+Enter");
      await page.waitForFunction(
        () => !document.querySelector<HTMLTextAreaElement>("#text")?.value,
      );
      assert.equal(commands.at(-1)?.thread, 7);
      assert.equal(commands.at(-1)?.consult, true);
      await page.click("#replyTo button");
      assert.equal(await write.inputValue(), "下書き");
      await page.uncheck("#consult");
      await page.click("#send");
      await page.waitForFunction(() =>
        document.querySelector("#postStatus")?.textContent.includes("保存"),
      );
      assert.equal(commands.at(-1)?.consult, false);
      await page.check("#consult");
    }
    await page.close();
  }
} finally {
  await browser.close();
}
