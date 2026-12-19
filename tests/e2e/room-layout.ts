import { strict as assert } from "node:assert";
import type { Page } from "playwright-core";

// Only the isolated browser's synthetic pointer is used here.
export async function verifyPanelWidths(page: Page) {
  const main = page.locator("#mainCam");
  const grip = main.getByRole("separator", { name: "メインビューの横幅" });
  const bounds = async () => {
    const left = await main.boundingBox();
    const right = await page.locator("#overviewCam").boundingBox();
    const third = await page.locator("#eyeCam").boundingBox();
    assert(left && right && third);
    return { left, right, third };
  };
  async function drag(delta: number, cancel = false, gap = false) {
    const box = await grip.boundingBox();
    assert(box);
    const x = box.x + (gap ? box.width + 5 : box.width / 2),
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 6 });
    await page.waitForSelector("#mainCam .widthGrip.moving");
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  }
  // The previous step switches from a narrow viewport back to desktop.
  // Wait for the grid's ResizeObserver before measuring the shared edge.
  await page.waitForFunction(() => {
    const boxes = ["mainCam", "overviewCam", "eyeCam"].map((id) => {
      const panel = document.getElementById(id);
      const rect = panel?.getBoundingClientRect();
      const width = panel
        ?.querySelector(".widthGrip")
        ?.getAttribute("aria-valuenow");
      return rect && Math.round(rect.width) === Number(width) ? rect : null;
    });
    return boxes.every((b) => b && b.top === boxes[0]?.top);
  });
  const original = await bounds();
  await drag(91);
  const changed = await bounds();
  assert(Math.abs(changed.left.width - original.left.width - 91) < 3);
  assert(Math.abs(changed.right.width - original.right.width + 91) < 3);
  assert.equal(changed.third.x, original.third.x);
  assert.equal(changed.left.height, original.left.height);
  await drag(-60, true, true);
  assert.equal((await bounds()).left.width, changed.left.width);
  await page.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      "#mainCam .viewport canvas:last-of-type",
    );
    return canvas && canvas.width === canvas.clientWidth;
  });
  await page.reload();
  await grip.waitFor();
  assert.equal((await bounds()).left.width, changed.left.width);
  await grip.press("ArrowLeft");
  assert((await bounds()).left.width < changed.left.width);
  await grip.dblclick();
  assert.equal((await bounds()).left.width, original.left.width);
  assert.equal((await bounds()).right.width, original.right.width);
  await drag(300, false, true);
  const wrapped = await bounds();
  assert(wrapped.left.width > original.left.width + 295);
  assert(wrapped.right.width >= 240);
  assert(wrapped.third.y > wrapped.left.y);
  const size = page.viewportSize();
  assert(size);
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await grip.isHidden());
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize(size);
  await grip.waitFor();
  assert.equal((await bounds()).left.width, wrapped.left.width);
  const reset = async () => {
    await page.click("#layout");
    await page.click("#resetLayout");
    await page.click("#layout");
  };
  await reset();
  assert.equal((await bounds()).left.width, original.left.width);
  assert.equal((await bounds()).third.x, original.third.x);
  await main.locator(".widthPreset").click();
  assert((await bounds()).left.width > original.left.width);
  await reset();

  // Saving a replay resize must not persist the temporary set of visible panels.
  await page.click("#eyeCam .panelHead button:last-child");
  await page.click("#back30");
  await page.waitForSelector("#dashboard.past #eyeCam");
  await grip.press("ArrowRight");
  await page.reload();
  await grip.waitFor();
  assert(await page.locator("#eyeCam").isHidden());
  const replayWidth = await main.boundingBox();
  assert(replayWidth && replayWidth.width > original.left.width);
  await reset();
}

// Run before the all-panel exercise. Each page has isolated browser storage.
export async function verifySpectator(page: Page) {
  const mode = async (name: string) =>
    page.locator("#desk").getByRole("button", { name, exact: true }).click();
  const main = page.locator("#mainCam"),
    side = page.locator("#activity");
  await page.waitForSelector(
    '#dashboard[data-workspace="観戦"] #mainCam .viewport',
  );
  const size = async () => {
    const view = await main.boundingBox(),
      info = await side.boundingBox();
    assert(view && info);
    return { view, info };
  };
  const original = await size();
  assert(original.view.width > original.info.width);
  assert(original.view.y < 200);
  await page.dragAndDrop("#mainCam .panelTitle", "#overviewCam .panelTitle");
  assert.equal(await page.getAttribute("#overviewCam", "data-slot"), "0");
  await page.dragAndDrop("#overviewCam .panelTitle", "#mainCam .panelTitle");
  assert.equal(await main.getAttribute("data-slot"), "0");
  await main.locator(".widthGrip").press("ArrowLeft");
  const adjusted = await size();
  assert(adjusted.view.width < original.view.width);
  assert(adjusted.info.width > original.info.width);
  await main.locator(".panelConfig").click();
  await page.click('[data-axis="h"][data-delta="40"]');
  await page.selectOption("#swapTarget", "eyeCam");
  await page.click("#swapPanel");
  const eye = page.locator("#eyeCam");
  assert.equal(await eye.getAttribute("data-slot"), "0");
  const top = await eye.boundingBox();
  assert(top && top.height > original.view.height + 35);
  await page.click("#layout");
  const hide = page.locator('#widgets [data-panel="overviewCam"]');
  await hide.focus();
  await hide.press("Enter");
  assert(await hide.evaluate((b) => b === document.activeElement));
  await page.click("#layout");
  await mode("指令");
  await mode("観戦");
  await page.reload();
  await eye.waitFor();
  assert(await page.isHidden("#overviewCam"));
  assert.equal(await eye.getAttribute("data-slot"), "0");
  assert.equal((await eye.boundingBox())?.height, top.height);
  assert.equal((await eye.boundingBox())?.width, top.width);
  await page.click("#layout");
  await page.click("#resetLayout");
  assert.equal(await main.getAttribute("data-slot"), "0");
  await page.click("#undoLayout");
  assert.equal(await eye.getAttribute("data-slot"), "0");
  await page.click("#resetLayout");
  await page.click("#layout");
  const viewport = page.viewportSize();
  assert(viewport);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await size();
  assert(mobile.view.y + mobile.view.height < 520 && mobile.info.y < 540);
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await page.setViewportSize(viewport);
  await mode("一覧");
}
