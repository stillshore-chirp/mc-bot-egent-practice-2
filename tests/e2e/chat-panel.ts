// Synthetic room only. Intercept every request, including writes.
import { materialQuestion } from "../../src/control/planning.js";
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
    if (tag.startsWith("mission")) {
      const job = jobs[0];
      assert.ok(job);
      jobs.push({
        ...job,
        id: 13,
        title: "畑の柵を作る",
        status: "queued",
        phase: "建築場所の確認待ち",
        priority: 60,
      });
    }
    if (tag.startsWith("material")) {
      const j = jobs[0];
      const m = messages.find((q) => q.id === 3);
      assert.ok(j && m);
      j.title = "遠征用の斧を用意";
      j.intent = { kind: "supply", item: "diamond_axe", count: 1 };
      j.phase = materialQuestion("diamond");
      m.text = j.title + " ・ " + j.phase;
    }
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
      plan?: { intent: unknown };
      action?: string;
      id?: number;
      thread?: number;
      consult?: boolean;
      effort?: string;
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
            runtime: {
              running: true,
              currentOperation: null,
              usage: { requestedReasoningEffort: "medium" },
            },
            memories: [],
          });
        case "/api/terrain":
          if (url.searchParams.get("rev")) return json({});
          return json({
            rev: "test",
            columns: [],
            features: [],
            slab: {
              x: Number(url.searchParams.get("x")),
              z: Number(url.searchParams.get("z")),
              y: 63,
              height: 1,
              side: 16,
              stride: 1,
              rle: true,
              palette: [null, "stone"],
              models: {},
              data: "AAEBAA==",
            },
          });
        case "/api/live":
          return json({
            position: { x: 0, y: 64, z: 0 },
            dimension: "overworld",
            landmarks: { home: { x: 4, y: 64, z: 0 } },
            entities: [],
            path: [],
            yaw: 0,
            pitch: 0,
            tick: 0,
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
          const target = messages.find((m) => m.id === command.id);
          if (target && command.action === "retry")
            target.recheckedAt = now + 600000;
          if (target && command.action === "accept") target.resolved = true;
          if (target && command.action === "resolve") target.resolved = true;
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
    if (tag.startsWith("order")) {
      await page.getByRole("button", { name: "指令", exact: true }).click();
      await page.locator("#jump12").waitFor();
      const orders = page.locator("#orders");
      await page.locator("#enqueue:enabled").waitFor();
      await orders.screenshot({
        path: "/tmp/chat-" + tag + "-" + String(width) + ".png",
      });
      console.log(
        "check orders",
        width,
        await orders.evaluate((e) => [e.clientWidth, e.scrollWidth]),
      );
      await page.selectOption("#place", "home");
      assert.match(await page.innerText("#placeText"), /本拠点.*東へ4/);
      assert.equal(await page.isVisible("#a"), false);
      assert.equal(commands.length, 0);
      await orders.screenshot({
        path: "/tmp/chat-" + tag + "-" + String(width) + "-home.png",
      });
      await page.click("#enqueue");
      assert.deepEqual(commands.at(-1)?.plan?.intent, {
        kind: "move",
        target: { x: 4, y: 64, z: 0 },
      });
      await page.selectOption("#action", "patrol");
      await page.selectOption("#place", "here");
      await page.selectOption("#place", "home");
      await page.click("#undoPoint");
      await page.selectOption("#place", "home");
      await page.click("#enqueue");
      assert.deepEqual(commands.at(-1)?.plan?.intent, {
        kind: "patrol",
        route: [
          { x: 0, y: 64, z: 0 },
          { x: 4, y: 64, z: 0 },
        ],
      });
      await page.selectOption("#action", "dig");
      await page.click("#chooseMap");
      assert.equal(await page.inputValue("#aimMode"), "area");
      await page.selectOption("#camera", "top");

      const canvas = page.locator("#canvas");

      const pick = async (offset: number) => {
        await page.waitForFunction(
          () =>
            Number(
              document.querySelector("#coverage")?.textContent.split("/")[0],
            ) >= 4,
        );
        const box = await canvas.boundingBox();
        assert.ok(box && box.height > 100);
        const previous =
          (await page.inputValue("#a")) + (await page.inputValue("#b"));
        for (let attempt = 0; attempt < 6; attempt++) {
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
          await canvas.click({
            position: { x: box.width / 2 + offset, y: box.height / 2 + 10 },
          });
          if (
            previous !==
            (await page.inputValue("#a")) + (await page.inputValue("#b"))
          )
            return;
        }
        assert.fail("map selection");
      };
      await pick(15);

      assert.match(await page.inputValue("#a"), /,63,/);
      await pick(45);
      assert.match(await page.inputValue("#b"), /,63,/);
      await page.click("#backToOrder");
      await page.click("#enqueue");
      const point = async (id: string) => {
        const [x, y, z] = (await page.inputValue(id)).split(",").map(Number);
        return { x, y, z };
      };
      assert.deepEqual(commands.at(-1)?.plan?.intent, {
        kind: "dig",
        a: await point("#a"),
        b: await point("#b"),
      });
      await page.selectOption("#action", "move");
      await page.click("#resetPlace");
      await page.click("#chooseMap");
      await pick(15);
      await page.click("#backToOrder");
      assert.match(await page.inputValue("#a"), /,64,/);
      await page.click("#manualPoint summary");
      await page.fill("#a", "1,67,-3");
      await page.click("#enqueue");
      assert.deepEqual(commands.at(-1)?.plan?.intent, {
        kind: "move",
        target: { x: 1, y: 67, z: -3 },
      });
      await page.selectOption("#action", "farm");
      await page.click("#resetPlace");
      assert.match(await page.innerText("#placeText"), /自動/);
      await page.click("#enqueue");
      assert.equal(
        (commands.at(-1)?.plan?.intent as { target: unknown }).target,
        null,
      );
      assert.equal(commands.length, 5);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    if (tag.startsWith("mission")) {
      await page.getByRole("button", { name: "指令", exact: true }).click();
      await page.locator("#jump12").waitFor();
      const mission = page.locator("#mission");
      await mission.screenshot({
        path: "/tmp/chat-" + tag + "-" + String(width) + ".png",
      });
      console.log(
        "check mission",
        width,
        await mission.evaluate((e) => [e.clientWidth, e.scrollWidth]),
      );
      if (tag !== "missionbefore") {
        assert.equal(await mission.locator("#job12").count(), 1);
        assert.equal(await mission.locator(".planNode").count(), 2);
        assert.equal(await mission.locator("#answer12").isVisible(), false);
        await page.locator("#jump12").press("Enter");
        assert.ok(
          await page
            .locator("#answer12")
            .evaluate((e) => e === document.activeElement),
        );
        await mission.screenshot({
          path: "/tmp/chat-" + tag + "-" + String(width) + "-answer.png",
        });
        assert.equal(
          await page.locator("#answer12").getByText("採取範囲の設定").count(),
          1,
        );
        await page.locator("#answer12").getByText("返信する").click();
        assert.match(await page.innerText("#replyTo"), /作業 #12/);
        assert.deepEqual(commands, []);
        await page.click("#closeChat");
        await page
          .getByRole("button", { name: "#12 を上へ", exact: true })
          .press("Enter");
        await page.waitForFunction(() =>
          document.querySelector("#hint")?.textContent.includes("受け付け"),
        );
        assert.deepEqual(commands.at(-1), {
          op: "arrange",
          action: "before",
          id: 12,
          other: 13,
        });
        await page.locator("#editJob13 summary").click();
        assert.ok(
          await page
            .locator("#editJob13")
            .getByText("保留", { exact: true })
            .isVisible(),
        );
        assert.deepEqual(errors, []);
      }
      await page.close();
      continue;
    }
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
    if (tag.startsWith("material")) {
      await page.click("#pendingView");
      const question = page.locator('#inbox [data-message="3"]');
      await question.waitFor();
      await shot("");
      console.log(
        "check shortage",
        width,
        await question.evaluate((e) => [e.clientWidth, e.scrollWidth]),
      );
      const description = await question.innerText();
      assert.match(description, /ダイヤモンドの斧/);
      assert.match(description, /返信は不要/);
      assert.doesNotMatch(description, /代替材|採取範囲|diamond/);
      assert.ok(await question.evaluate((e) => e.scrollWidth <= e.clientWidth));
      await question.getByText("不足数を聞く").click();
      assert.equal(
        await page.inputValue("#text"),
        "材料はあと何個必要ですか？",
      );
      assert.ok(await page.isChecked("#consult"));
      assert.match(await page.innerText("#replyTo"), /作業 #12/);
      assert.doesNotMatch(await page.innerText("#replyTo"), /代替材/);
      assert.equal(commands.length, 0);
      await page.fill("#text", "下書き");
      await page.click("#pendingView");
      await question.getByText("不足数を聞く").click();
      assert.equal(await page.inputValue("#text"), "下書き");
      await page.click("#closeChat");
      await page.getByRole("button", { name: "指令", exact: true }).click();
      await page.click("#jump12");
      const answer = page.locator("#answer12");
      assert.equal(await answer.getByText("採取範囲の設定").count(), 0);
      assert.equal(await answer.getByText("供給保管庫の設定").count(), 1);
      assert.match(await answer.innerText(), /#3 再試行/);
      await answer.getByText("再確認して再開").click();
      await answer.getByText(/再確認済み/).waitFor();
      assert.deepEqual(commands, [{ op: "message", id: 3, action: "retry" }]);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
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
    assert.ok(
      await panel.evaluate(
        (e) =>
          e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight,
      ),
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
      assert.equal(await page.innerText("#pendingView"), "確認待ち 2");
      await page.click("#pendingView");
      assert.deepEqual(await ids(), [3, 6]);
      assert.equal(await page.isVisible("#text"), false);
      await shot("-wait");
      await page
        .getByRole("button", { name: "再確認する", exact: true })
        .click();
      await page
        .locator("#inbox")
        .getByText(/材料待ち #3/)
        .waitFor();
      assert.equal(commands.at(-1)?.id, 3);
      assert.equal(commands.at(-1)?.action, "retry");
      assert.equal(await page.innerText("#pendingView"), "確認待ち 2");
      await page
        .locator("#inbox")
        .getByText("回答する", { exact: true })
        .click();
      assert.deepEqual(await ids(), [5, 6]);
      assert.match(await page.innerText("#replyTo"), /対岸/);
      await page.click("#replyTo button");
      await page.selectOption("#toTopic", "general");
      const effort = page.getByLabel("推論強度", { exact: true });
      assert.equal(await effort.inputValue(), "");
      assert.equal(
        await effort.locator("option").first().innerText(),
        "既定（中）",
      );
      await effort.selectOption("high");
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
      await shot("-reply");
      console.log(
        "check reply",
        width,
        await panel.evaluate((e) => [
          e.clientWidth,
          e.scrollWidth,
          e.clientHeight,
          e.scrollHeight,
        ]),
      );
      assert.ok(
        await panel.evaluate(
          (e) =>
            e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight,
        ),
      );
      assert.ok(
        await page
          .locator("#send")
          .evaluate(
            (e) => e.getBoundingClientRect().right <= window.innerWidth,
          ),
      );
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
      assert.equal(commands.at(-1)?.effort, "high");
      await page.click("#replyTo button");
      assert.equal(await write.inputValue(), "下書き");
      await page.uncheck("#consult");
      assert.ok(await effort.isDisabled());
      await page.click("#send");
      await page.waitForFunction(() =>
        document.querySelector("#postStatus")?.textContent.includes("保存"),
      );
      assert.equal(commands.at(-1)?.consult, false);
      assert.equal(commands.at(-1)?.effort, undefined);
      await page.check("#consult");
      await effort.selectOption("");
      await write.fill("畑の広さを教えて");
      await page.click("#send");
      await page.waitForFunction(
        () => !document.querySelector<HTMLTextAreaElement>("#text")?.value,
      );
      assert.equal(commands.at(-1)?.consult, true);
      assert.equal(commands.at(-1)?.effort, undefined);
      const job = jobs[0],
        question = messages.find((m) => m.id === 3);
      assert.ok(job && question);
      job.status = "queued";
      question.resolved = true;
      messages.unshift({
        id: 21,
        from: "bot",
        text: "畑を広げますか？",
        topic: "general",
        proposal: { kind: "supply", item: "wheat", count: 4 },
        proposalDimension: "overworld",
        at: now + 700000,
      });
      revision++;
      await page.click("#pendingView");
      await page
        .locator("#inbox")
        .getByText(/提案 #21/)
        .waitFor();
      assert.deepEqual(await ids(), [21, 6]);
      await page.locator("#inbox").getByText("承認", { exact: true }).click();
      await page.locator("#pendingView").getByText("確認待ち 1").waitFor();
      assert.equal(commands.at(-1)?.id, 21);
      await page.locator("#inbox").getByText("質問を閉じる").click();
      await page
        .locator("#inbox")
        .getByText("確認待ちはありません。")
        .waitFor();
      job.status = "waiting";
      messages.unshift({
        id: 22,
        from: "system",
        topic: "question",
        text: "入口を広げますか？",
        approval: "passage",
        job: 12,
        at: now + 800000,
      });
      job.phase = "入口を広げますか？";
      revision++;
      await page.locator("#inbox").getByText("承認して再開").click();
      assert.equal(commands.at(-1)?.action, "accept");
      assert.equal(commands.at(-1)?.id, 22);
      await page
        .locator("#inbox")
        .getByText("確認待ちはありません。")
        .waitFor();
      const titles = [
        "小屋を建てる",
        "東の橋を直す",
        "畑を広げる",
        "西の橋を直す",
        "倉庫を建てる",
        "牧場を囲う",
      ];
      for (const [i, title] of titles.entries()) {
        const id = 30 + i,
          root = 100 + i;
        jobs.push({
          ...job,
          id,
          title,
          status: "waiting",
          phase: "oak_log が不足。供給元を指定してください。",
        });
        messages.unshift({
          id: root,
          from: "system",
          topic: "question",
          text: title + "の資材確認",
          read: true,
          job: id,
          at: now + 900000,
        });
      }
      for (const i of [0, 4, 3, 2, 1, 5]) {
        messages.unshift({
          id: 120 + i,
          from: "owner",
          topic: "question",
          text: "別の木材も使えますか？",
          thread: 100 + i,
          read: true,
          at: now + 920000,
        });
        messages.unshift({
          id: 140 + i,
          from: "bot",
          topic: "question",
          text: "シラカバの原木で進めますか？",
          thread: 100 + i,
          read: true,
          draft: true,
          at: now + 960000,
        });
      }
      revision++;
      await page.getByText("確認待ち 12", { exact: true }).waitFor();
      const groups = page.locator("#inbox .requestGroup");
      assert.equal(await groups.count(), 6);
      for (const [i, title] of titles.entries()) {
        const group = groups.filter({ hasText: title });
        assert.equal(await group.count(), 1);
        assert.deepEqual(
          await group
            .locator("article")
            .evaluateAll((rows) =>
              rows.map((row) => Number(row.getAttribute("data-message"))),
            ),
          [100 + i, 140 + i],
        );
      }
      await page.click("#talkView");
      await page.click("#pendingView");
      await shot("-many");
      const bridge = groups.filter({ hasText: "東の橋を直す" });
      await bridge.locator("summary").press("Enter");
      await bridge.getByText("回答する").click();
      assert.deepEqual(await ids(), [101, 121, 141]);
      assert.match(await page.innerText("#replyTo"), /東の橋を直す/);
      await write.fill("別の候補を教えて");
      await page.click("#send");
      await page.waitForFunction(
        () => !document.querySelector<HTMLTextAreaElement>("#text")?.value,
      );
      assert.equal(commands.at(-1)?.thread, 101);
      await page.click("#pendingView");
      assert.ok(await bridge.getByText("回答する").isVisible());
      await bridge.getByText("質問を閉じる").click();
      await page.getByText("確認待ち 11", { exact: true }).waitFor();
      assert.equal(commands.at(-1)?.id, 141);
      assert.equal(await bridge.locator("article").count(), 1);
      assert.equal(
        await groups
          .filter({ hasText: "西の橋を直す" })
          .locator("article")
          .count(),
        2,
      );
      assert.deepEqual(errors, []);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
