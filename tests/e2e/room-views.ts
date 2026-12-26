import { strict as assert } from "node:assert";
import type { Page } from "playwright-core";
import type { LocalRcon } from "./local-rcon.js";

// This fixture is disposable. Remove only its tagged mobs before building.
export async function verifyRoomViews(
  page: Page,
  rcon: LocalRcon,
  botName: string,
  path?: string,
) {
  const disclosure = page.locator("body > header .independent");
  assert.ok(await disclosure.isVisible());
  assert.match(
    await disclosure.innerText(),
    /Minecraftの非公式.*Mojang・Microsoft/u,
  );
  assert.equal(await page.inputValue("#horizon"), "198");
  assert.equal(await page.inputValue("#radius"), "96");
  assert.equal(await page.inputValue("#npcLanguage"), "auto");
  await page.evaluate(() =>
    localStorage.setItem(
      "companion.ui.v2",
      JSON.stringify({ options: { horizon: "30", radius: "48" } }),
    ),
  );
  await page.reload();
  await page.locator("#desk").getByRole("button", { name: "一覧" }).click();
  await page.waitForSelector("#dashboard:visible");
  assert.equal(await page.inputValue("#horizon"), "270");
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
    // With the HUD disabled these views must leave their whole annotation
    // canvas empty even with labelled entities next to the bot.
    await page.selectOption("#mainCam select", "back");
    for (const id of ["mainCam", "eyeCam"]) {
      const toggle = page.locator("#" + id + " .hud3");
      await toggle.click();
      await page.waitForSelector("#" + id + " .withHud", { state: "detached" });
      await page.waitForFunction((id) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          "#" + id + " .viewport canvas:last-of-type",
        );
        if (!canvas) return false;
        const ctx = canvas.getContext("2d");
        return (
          !!ctx &&
          !ctx
            .getImageData(0, 0, canvas.width, canvas.height)
            .data.some(Boolean)
        );
      }, id);
      assert.equal(await toggle.getAttribute("aria-pressed"), "false");
      await toggle.click();
      await page.waitForSelector("#" + id + " .withHud");
    }
    assert.equal(await page.isVisible("#overviewCam .hud3"), false);
    const contents = [
      ["weapon.mainhand", "diamond_pickaxe"],
      ["weapon.offhand", "shield"],
      ["armor.head", "iron_helmet"],
      ["hotbar.1", "torch 32"],
      ["hotbar.2", "bread 8"],
      ["hotbar.3", "oak_stairs 16"],
      ["hotbar.4", "water_bucket"],
      ["hotbar.5", "iron_sword"],
      ["hotbar.6", "oak_log 7"],
      ["hotbar.7", "red_bed"],
      ["hotbar.8", "bow"],
      ["inventory.0", "apple 4"],
      ["inventory.1", "iron_ingot 12"],
      ["inventory.2", "cobblestone 64"],
      ["inventory.3", "stick 12"],
      ["inventory.4", "chest 2"],
    ] as const;
    for (const [slot, item] of contents)
      await rcon.command(
        "item replace entity " +
          botName +
          " " +
          slot +
          " with minecraft:" +
          item,
      );
    await page.click("#bagToggle");
    await page.waitForSelector('#barSlots .current[title*="diamond_pickaxe"]');
    assert.equal(await page.locator("#bagSlots button").count(), 27);
    assert.equal(await page.locator("#barSlots button").count(), 9);
    await page.waitForSelector('#armorSlots [title*="shield"]');
    await page.click('#bagSlots [data-slot="9"]');
    await page.waitForSelector('#bagSlots [title*="apple × 4"]');
    await page.fill("#bagSearch", "リンゴ");
    assert.equal(
      await page.locator("#bagSlots .match").getAttribute("data-slot"),
      "9",
    );
    assert.equal(await page.locator("#bagSlots button").count(), 27);
    await page.fill("#bagSearch", "");
    if (path)
      await page
        .locator("#bag")
        .screenshot({ path: path.replace(/\.png$/u, "-bag.png") });
    await rcon.command(
      "item replace entity " + botName + " inventory.0 with minecraft:apple 5",
    );
    await page.waitForSelector('#bagSlots [title*="apple × 5"]');
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#bag"), false);
    await rcon.command(
      "tp @e[tag=room_views,type=minecraft:villager] -4 70 -4",
    );
    for (const mode of ["eye", "back"]) {
      await page.selectOption("#mainCam select", mode);
      await page.locator("#mainCam .withHud").waitFor();
      await page.waitForTimeout(450);
      if (path)
        await page
          .locator("#mainCam")
          .screenshot({ path: path.replace(/\.png$/u, "-" + mode + ".png") });
    }
    for (const [slot] of contents)
      await rcon.command(
        "item replace entity " + botName + " " + slot + " with air",
      );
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
    await page.selectOption("#horizon", "90", { force: true });
    await page.selectOption("#radius", "48", { force: true });
    await page.reload();
    await page.locator("#desk").getByRole("button", { name: "一覧" }).click();
    await page.waitForSelector("#dashboard:visible");
    await roster(["cow", "villager", "chicken"]);
    assert.equal(await page.inputValue("#horizon"), "90");
    assert.equal(await page.inputValue("#radius"), "48");
    await page.selectOption("#horizon", "198", { force: true });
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
        await page.click("#manualPoint summary");
        await page.fill("#a", "");
        await page.click("#manualPoint summary");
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
