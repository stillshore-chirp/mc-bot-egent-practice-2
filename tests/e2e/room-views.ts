import { strict as assert } from "node:assert";
import type { Page } from "playwright-core";
import type { LocalRcon } from "./local-rcon.js";

// This fixture is disposable. Remove only its tagged mobs before building.
export async function verifyRoomViews(
  page: Page,
  rcon: LocalRcon,
  path?: string,
) {
  const disclosure = page.locator("body > header .independent");
  assert.ok(await disclosure.isVisible());
  assert.match(
    await disclosure.innerText(),
    /Minecraftの非公式.*Mojang・Microsoft/u,
  );
  assert.equal(await page.inputValue("#horizon"), "66");
  assert.equal(await page.inputValue("#radius"), "96");
  assert.equal(await page.inputValue("#npcLanguage"), "auto");
  await page.evaluate(() =>
    localStorage.setItem(
      "companion.ui.v2",
      JSON.stringify({ options: { horizon: "30", radius: "48" } }),
    ),
  );
  await page.reload();
  await page.waitForSelector("#dashboard:visible");
  assert.equal(await page.inputValue("#horizon"), "90");
  assert.equal(await page.inputValue("#radius"), "144");
  for (const [mob, at] of [
    ["villager", "-3 70 -2"],
    ["cow", "4 70 -1"],
    ["chicken", "1 70 -4"],
    ["cow", "7 70 -7"],
  ] as const) {
    await rcon.command(
      `summon minecraft:${mob} ${at} {Tags:["room_views"],Silent:1b,NoAI:1b,Invulnerable:1b}`,
    );
  }
  const roster = async (names: [string, string, string]) =>
    page.waitForFunction((words) => {
      const list = document.querySelector("#nearby")?.textContent ?? "";
      return (
        words.every((word) => list.includes(word + " #")) &&
        list.split(words[0] + " #").length === 3
      );
    }, names);
  try {
    await roster(["ウシ", "村人", "ニワトリ"]);
    await page.selectOption("#mainCam select", "orbit");
    await page.waitForFunction(() =>
      document
        .querySelector("#mainCam .camReadout")
        ?.textContent.match(/3D|CPU/u),
    );
    if (path)
      await page
        .locator("#mainCam")
        .screenshot({ path: path.replace(/\.png$/u, "-npcs.png") });
    // The isolated world starts at noon. Check all cameras against the
    // server clock and verify the actual pixels change as well as the badge.
    const clock = async (phase: string) =>
      page.waitForFunction(
        (label) =>
          [
            ...document.querySelectorAll(".camFeed:not([hidden]) .camBadge"),
          ].filter(
            (b) =>
              b.getClientRects().length > 0 && b.textContent.includes(label),
          ).length === 3,
        phase,
      );
    const brightness = () =>
      page
        .locator("#mainCam .viewport canvas")
        .first()
        .evaluate((node) => {
          const sample = document.createElement("canvas");
          sample.width = 48;
          sample.height = 32;
          const ctx = sample.getContext("2d");
          if (!ctx) throw Error("Cannot measure camera lighting");
          ctx.drawImage(node as HTMLCanvasElement, 0, 0, 48, 32);
          const pixels = ctx.getImageData(0, 0, 48, 32).data;
          return pixels.reduce((v, n, i) => v + (i % 4 === 3 ? 0 : n), 0);
        });
    await clock("昼");
    const noon = await brightness();
    try {
      await rcon.command("time set midnight");
      await clock("夜");
      assert.ok((await brightness()) < noon * 0.85);
    } finally {
      await rcon.command("time set noon");
    }
    await clock("昼");
    await page.selectOption("#npcLanguage", "raw");
    await roster(["cow", "villager", "chicken"]);
    // Save a new minimum whose numeric value is also a legacy maximum.
    await page.selectOption("#horizon", "30", { force: true });
    await page.selectOption("#radius", "48", { force: true });
    await page.reload();
    await page.waitForSelector("#dashboard:visible");
    await roster(["cow", "villager", "chicken"]);
    assert.equal(await page.inputValue("#horizon"), "30");
    assert.equal(await page.inputValue("#radius"), "48");
    await page.selectOption("#horizon", "66", { force: true });
    await page.selectOption("#radius", "96", { force: true });
    await page.selectOption("#npcLanguage", "auto");
    for (const [id, mode] of [
      ["mainCam", "orbit"],
      ["mainCam", "back"],
      ["eyeCam", "eye"],
      ["overviewCam", "high"],
    ] as const) {
      const panel = page.locator("#" + id);
      await panel.locator("select").selectOption(mode);
      const canvas = panel.locator(".viewport canvas:last-of-type");
      await canvas.dispatchEvent("wheel", { deltaY: 4000 });
      await panel.locator(".camReadout").filter({ hasText: "6.0×" }).waitFor();
      if (mode === "high") {
        await canvas.click();
        assert.ok(await page.inputValue("#a"));
        await page.fill("#a", "");
      }
      await panel.locator(".center3").click();
      await panel
        .locator(".camReadout")
        .filter({ hasText: "6.0×" })
        .waitFor({ state: "hidden" });
    }
  } finally {
    await rcon.command("kill @e[tag=room_views]");
  }
}
