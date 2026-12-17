/*
 * The LCD1602's 16 pins are drawn before the pointer is anywhere near them,
 * each exactly where its wire connects; and an LCD added from the library
 * can be wired from scratch by dragging from them until real firmware writes
 * its text.
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const PINS = ["VSS", "VDD", "V0", "RS", "RW", "E", "D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7", "A", "K"];
const lcd = (page) => page.locator('.part[data-part="lcd1"] .part-lcd');

/** The firmware of example L on a bare LaunchPad, with an LCD just added from the library, at Fit. */
async function open(page, size) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await page.setViewportSize(size);
  await page.goto("/");
  await expect(page.locator("#exampleSummary")).not.toBeEmpty();
  await page.selectOption("#exampleSelect", "lcd1602-hello");
  await expect(page.locator(".wire")).not.toHaveCount(0);
  await page.evaluate(() => window.__tm4c.load(JSON.stringify({ version: 1, parts: [{ type: "tm4c123gxl-launchpad", id: "board1", top: 0, left: 0 }], connections: [] })));
  await expect(page.locator(".wire")).toHaveCount(0);
  await page.getByRole("button", { name: /Part/ }).click();
  await page.locator('.library-item[data-type="lcd1602"]').click();
  await expect(lcd(page)).toHaveCount(1);
  await page.locator("#circuitCanvas").press("Escape");
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.mouse.move(5, 5);
  return errors;
}

const centre = async (page, endpoint) => {
  const [part, name] = endpoint.split(":");
  const box = await page.locator(`.pin-anchor[data-part="${part}"][data-pin="${name}"]`).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
  test(`all 16 LCD pins are visible before hover at ${size.width}x${size.height}`, async ({ page }) => {
    const errors = await open(page, size);
    const pads = lcd(page).locator(".lcd-pad");
    await expect(pads).toHaveCount(PINS.length);
    const shot = (await page.screenshot({ path: `test-results/lcd-pins-${size.width}x${size.height}.png` })).toString("base64");
    const boxes = [];
    for (const [index, name] of PINS.entries()) {
      const box = await pads.nth(index).boundingBox();
      const at = await centre(page, `lcd1:${name}`);
      expect(Math.hypot(box.x + box.width / 2 - at.x, box.y + box.height / 2 - at.y), `${name} is drawn where its wire connects`).toBeLessThan(0.5);
      boxes.push(box);
    }
    // What is really on the screen: the pads' own colour, in the pixels of the screenshot.
    const gold = await page.evaluate(async ({ shot, boxes }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), (c) => c.charCodeAt(0))], { type: "image/png" }));
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      return boxes.map((box) => {
        const { data } = context.getImageData(Math.floor(box.x), Math.floor(box.y), Math.ceil(box.width), Math.ceil(box.height));
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          count += data[i] > 170 && data[i + 1] > 130 && data[i + 2] < 140 ? 1 : 0;
        }
        return count;
      });
    }, { shot, boxes });
    PINS.forEach((name, index) => expect(gold[index], `${name}: gold pixels on the screen`).toBeGreaterThanOrEqual(4));
    expect(errors).toEqual([]);
  });
}

test("an LCD wired from scratch from its visible pins shows the firmware's text", async ({ page }) => {
  const errors = await open(page, { width: 1440, height: 900 });
  // The same connections as the example's own circuit.
  const { connections } = JSON.parse(await readFile(new URL("../examples/lcd1602-hello/diagram.json", import.meta.url), "utf8"));
  for (const [index, [board, pin]] of connections.entries()) {
    const from = await centre(page, pin);
    const to = await centre(page, board);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator(`.wire[data-from="${pin}"][data-to="${board}"]`), `${pin} to ${board}`).toHaveCount(1);
    await expect(page.locator(".wire")).toHaveCount(index + 1);
  }
  await page.locator("#circuitCanvas").press("Escape");
  await page.mouse.move(5, 5);
  await page.screenshot({ path: "test-results/lcd-pins-wired.png" });

  await page.click("#runButton");
  await expect(lcd(page)).toHaveAttribute("data-row0", "Hello, TM4C123! ", { timeout: 120_000 });
  await page.screenshot({ path: "test-results/lcd-pins-running.png" });
  await page.click("#stopButton");
  expect(errors).toEqual([]);
});
