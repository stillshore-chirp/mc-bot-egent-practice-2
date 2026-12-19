// Standalone synthetic browser check. Do not connect to a bot or use personal data.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { renderDashboardPage } from "../../src/dashboard/page.js";

const sample = {
  running: true,
  executingHead: true,
  work: {
    activity: "camp",
    status: "active",
    idle: 0,
    changes: 1,
    phase: "木を探す",
    method: "search",
    needs: { walls: 7, stone: true, table: true, pick: true, wood: 16 },
    resource: "log",
  },
  workGoal: {
    title: "石と木の屋根付き作業場",
    successCondition: "作業台、石の基礎、背面の壁、屋根を現地で確認",
  },
  currentOperation: {
    kind: "look_sweep",
    startedAt: new Date(1233000).toISOString(),
  },
};
const browser = await chromium.launch({
  headless: true,
  channel: "chrome",
  args: ["--mute-audio", "--no-first-run", "--disable-background-networking"],
});
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 980 } });
  let errors = 0;
  page.on("pageerror", () => errors++);
  await page.route("**/*", (route) => route.abort());
  page.setDefaultTimeout(4000);
  // Only replace the data source. Use the same markup, styles, and event handlers.
  const fixture = renderDashboardPage("sample", true)
    .replace(
      "async function refreshClock() {",
      "async function refreshClock() {return;",
    )
    .replace("queueMicrotask(() => void positionLoop());", "")
    .replace(
      "function showLogin(message)",
      `
    dashboard.hidden=false;
    document.addEventListener("fixture", e=>{
      historyAt=e.detail.replay?1234000:0;
      showActivity({gap:e.detail.gap,sample:{status:e.detail.status},at:1234000,results:[],points:[[1174000]]});
    });
    return;
    function showLogin(message)`,
    );
  await page.route("http://fixture.invalid/", (route) =>
    route.fulfill({ body: fixture, contentType: "text/html" }),
  );
  await page.goto("http://fixture.invalid/");
  await page.addStyleTag({
    content: `
    body{margin:0}
    #panels{display:block;padding:0;margin:0}
    #panels #activity{width:430px;height:830px;display:flex;flex-direction:column;container-type:inline-size;margin:0}
    #dock,#current{display:none}
  `,
  });
  await page.evaluate(() => {
    const panel = document.getElementById("activity");
    if (!panel) throw Error();
    panel.hidden = false;
    for (let el: Element = panel; el !== document.body;) {
      const parent = el.parentElement;
      if (!parent) throw Error();
      for (const child of Array.from(parent.children))
        if (child !== el && child instanceof HTMLElement)
          child.style.setProperty("display", "none", "important");
      el = parent;
    }
  });
  const frame = async (
    status: object = sample,
    replay = false,
    gap = false,
  ) => {
    await page.evaluate(
      (detail) =>
        document.dispatchEvent(new CustomEvent("fixture", { detail })),
      { status, replay, gap },
    );
  };
  await frame();
  const panel = page.locator("#activity");
  const graph = page.locator("#goalOrbit");
  const dir = process.argv[2];
  if (dir) {
    await panel.screenshot({ path: dir + "/panel.png" });
  }
  if (dir && process.argv[3] === "frames") {
    // Sample the live CSS animations at a fixed 16 fps. Reusing observations
    // between switches also verifies that arriving frames do not reset motion.
    await panel.evaluate((el) => {
      el.style.width = "720px";
    });
    await page.waitForSelector('#goalOrbit[data-flow="on"]');
    await page.waitForTimeout(100);
    const choices = [
      ["search", "look_sweep", "木を探す"],
      ["extract", "dig", "作業場の木材を集める"],
      ["pickup", "collect_item", "原木を回収"],
    ] as const;
    for (const [i, [method, kind, phase]] of choices.entries()) {
      const status = {
        ...sample,
        work: { ...sample.work, phase, method },
        currentOperation: { ...sample.currentOperation, kind },
      };
      for (let tick = 0; tick < 40; tick++) {
        await frame(status);
        const clock = tick * 62.5;
        const count = await graph.evaluate((el, t) => {
          const anim = el.getAnimations({ subtree: true });
          for (const a of anim) {
            a.pause();
            a.currentTime = t;
          }
          return anim.length;
        }, clock);
        assert(count > 0);
        const clip = await graph.boundingBox();
        assert(clip);
        await page.screenshot({
          clip,
          path:
            dir + "/frames/" + String(i * 40 + tick).padStart(3, "0") + ".png",
        });
      }
    }
    await panel.evaluate((el) => {
      el.style.width = "430px";
    });
    await page.waitForTimeout(100);
    await frame(sample, true);
    await frame();
  }
  if (process.argv[3] !== "baseline") {
    const active = graph.locator('[data-kind="current"]:is(button)');
    await graph.locator("#orbitMap button").first().waitFor();
    assert.equal(await active.count(), 1);
    await page.waitForSelector('#goalOrbit[data-flow="on"]');
    const pulse = graph.locator("path.impulse").first();
    const offset = () =>
      pulse.evaluate((el) => getComputedStyle(el).strokeDashoffset);
    const before = await offset();
    await page.waitForTimeout(150);
    assert.notEqual(await offset(), before);
    const joint = graph
      .getByRole("button", { name: /板材 16 枚/ })
      .filter({ hasText: "板材" });
    await joint.press("Enter");
    assert.match(
      await graph.locator("#orbitDetail").innerText(),
      /壁と屋根、作業台、採掘道具/,
    );
    await frame();
    assert(await joint.evaluate((el) => el === document.activeElement));
    await joint.press("Enter");
    await page.locator("#orbitMotion").click();
    assert.equal(await graph.getAttribute("data-flow"), "off");
    await page.locator("#orbitMotion").click();
    await page.locator("#orbitExpand").press("Enter");
    assert(await page.locator("#orbitDialog").isVisible());
    if (dir)
      await page
        .locator("#orbitDialog")
        .screenshot({ path: dir + "/large.png" });
    await page.keyboard.press("Escape");
    await page.waitForSelector("#orbitDialog", { state: "hidden" });
    await page.waitForFunction(
      () => document.activeElement?.id === "orbitExpand",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await graph.evaluate((el) => el.getAnimations({ subtree: true }).length),
      0,
    );
    assert(await graph.locator("#orbitMotion").isHidden());
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await frame(sample, true);
    assert.equal(await graph.getAttribute("data-flow"), "off");
    assert.equal(await graph.locator("path.impulse").count(), 0);
    await frame({ ...sample, stopped: true });
    assert.equal(await active.count(), 0);
    await frame({
      ...sample,
      work: {
        ...sample.work,
        activity: "timber",
        needs: undefined,
        objective: "建築材料を確保する",
      },
      workGoal: { title: "原木を4個集める" },
    });
    await panel.evaluate((el) => {
      el.style.width = "251px";
    });
    await page.waitForTimeout(120);
    if (dir) await graph.screenshot({ path: dir + "/narrow.png" });
    assert(await graph.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.locator("#expandActivity").click();
    assert(await page.locator("#actGoal").isVisible());
    await frame({
      running: true,
      goal: { title: "<img src=x onerror=alert(1)>" },
    });
    assert.equal(await graph.locator("img").count(), 0);
    await graph.locator("#orbitExpand").click();
    await frame({}, false, true);
    assert(await graph.isHidden());
    assert(await page.locator("#orbitDialog").isHidden());
    await frame();
    assert.equal(await active.count(), 1);
  }
  assert.equal(errors, 0);
} finally {
  await browser.close();
}
