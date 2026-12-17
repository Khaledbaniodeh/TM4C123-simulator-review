/*
 * A short network drop does not end the run. The page says "Reconnecting…",
 * follows the same session again, and shows what a page that was never
 * disconnected would show: the LCD's text, the pins, each message once.
 * The drop: the page's event stream is closed and reports an error, as the
 * browser does when the network fails, and every request about the session
 * fails until the network is back. The server and the firmware run on.
 */
import { expect, test } from "@playwright/test";

async function open(page, example) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.__streams = [];
    window.EventSource = class extends Real {
      constructor(...args) {
        super(...args);
        window.__streams.push(this);
      }
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("#exampleSummary")).not.toBeEmpty();
  await page.selectOption("#exampleSelect", example);
  return errors;
}

const SESSION = "**/api/sessions/**";
const status = (page) => page.locator("#simulationStatus");
const row = (page, gpio) => page.locator(`#pinTable tr[data-pin="${gpio}"]`);
const run = (page) => page.click("#runButton");

async function dropNetwork(page) {
  await page.route(SESSION, (route) => route.abort("internetdisconnected"));
  await page.evaluate(() => {
    const stream = window.__streams.at(-1);
    stream.close();
    stream.dispatchEvent(new Event("error"));
  });
  await expect(status(page)).toHaveText("Reconnecting…");
}
const restoreNetwork = (page) => page.unroute(SESSION);

/** The numbers of the messages the page received (Events tab, which keeps the newest 2,000). */
const received = (page) => page.evaluate(() => [...document.querySelectorAll("#eventsOutput .event-line")].map((line) => JSON.parse(line.textContent).id));
/** How often a text was logged, counting the rows the console folds together. */
const logged = (page, text) => page.evaluate((wanted) => [...document.querySelectorAll("#consoleOutput .console-line")]
  .filter((line) => line.querySelector(".console-message").textContent.includes(wanted))
  .reduce((sum, line) => sum + Number(line.querySelector(".console-count")?.textContent.slice(1) ?? 1), 0), text);

test("the LCD is right after a drop before its text and after one while it counts; nothing is logged twice, and Stop works", async ({ page }) => {
  const errors = await open(page, "lcd1602-hello");
  const lcd = page.locator('.part[data-part="lcd1"] .part-lcd');
  const count = async () => Number((await lcd.getAttribute("data-row1")).match(/n=(\d+)/)?.[1] ?? -1);
  await run(page);
  await expect(status(page)).toHaveText("Running", { timeout: 120_000 });
  for (const drop of ["before the text", "while it counts"]) {
    await dropNetwork(page);
    const during = await lcd.getAttribute("data-row1");
    console.log(`${drop}: the connection broke at line 2 = ${JSON.stringify(during)}`);
    await expect(page.locator("#pauseButton")).toBeDisabled();
    await expect(page.locator("#stopButton")).toBeEnabled();
    await page.waitForTimeout(3_000);
    expect(await lcd.getAttribute("data-row1"), "nothing arrives meanwhile").toBe(during);
    await page.screenshot({ path: "test-results/reconnect-lost.png" });
    await restoreNetwork(page);

    await expect(status(page)).toHaveText("Running", { timeout: 30_000 });
    await expect(lcd).toHaveAttribute("data-row0", "Hello, TM4C123! ", { timeout: 60_000 });
    await expect(lcd).toHaveAttribute("data-row1", /^LCD1602 □ n=\d {3}$/);
    const shown = await count();
    await expect.poll(count, { timeout: 60_000 }).not.toBe(shown); // and it goes on
  }
  await page.screenshot({ path: "test-results/reconnect-back.png" });

  const ids = await received(page);
  expect(ids, "each message once, in order, none missing").toEqual(ids.map((_, index) => ids[0] + index));
  for (const [text, times] of [["CPU running.", 1], ["Firmware loaded.", 1], ["Connection to the simulator lost.", 2], ["Reconnected to the same simulation.", 2]]) {
    expect(await logged(page, text), text).toBe(times);
  }

  const session = await page.evaluate(() => new URL(window.__streams.at(-1).url).pathname.replace("/events", ""));
  await page.click("#stopButton");
  await expect(status(page)).toHaveText("Stopped", { timeout: 30_000 });
  await expect(page.locator("#runButton")).toBeEnabled();
  // The page shows "Stopped" while the server still closes Renode.
  await expect.poll(async () => (await page.request.get(session)).status(), { message: "the session ends in the server", timeout: 30_000 }).toBe(404);
  expect(errors).toEqual([]);
});

test("a switch released during a drop does not stay pressed", async ({ page }) => {
  const errors = await open(page, "sw1-red-led");
  await run(page);
  await expect(row(page, "PF4")).toContainText("internal pull-up", { timeout: 120_000 });
  await page.locator("#sw1Button").hover();
  await page.mouse.down();
  await expect(page.locator("#redLed")).toHaveClass(/active/);
  await dropNetwork(page);
  await page.mouse.up();
  await page.waitForTimeout(1_000);
  await expect(page.locator("#redLed"), "the board as last seen").toHaveClass(/active/);
  await restoreNetwork(page);
  await expect(row(page, "PF4")).toContainText("HIGH", { timeout: 30_000 });
  await expect(page.locator("#redLed")).not.toHaveClass(/active/);
  await expect(status(page)).toHaveText("Running");
  expect(await logged(page, "SW1 pressed")).toBe(1);
  expect(await logged(page, "SW1 released")).toBe(1);

  // The connection can also fail first for a request: that switch change is not lost either.
  await page.route(SESSION, (route) => route.abort("internetdisconnected"));
  await page.mouse.down();
  await expect(status(page)).toHaveText("Reconnecting…");
  await restoreNetwork(page);
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 30_000 });
  await page.mouse.up();
  await expect(page.locator("#redLed")).not.toHaveClass(/active/);
  await page.click("#stopButton");
  await expect(status(page)).toHaveText("Stopped", { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test("a run that ended during the drop says so, and Run starts a new one", async ({ page }) => {
  const errors = await open(page, "gpiof-red-led");
  await run(page);
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 120_000 });
  await dropNetwork(page);
  const session = await page.evaluate(() => new URL(window.__streams.at(-1).url).pathname.replace("/events", ""));
  expect((await page.request.post(`${session}/control`, { data: { action: "stop" } })).ok()).toBe(true);
  await restoreNetwork(page);
  await expect(status(page)).toHaveText("Stopped", { timeout: 30_000 });
  await expect(page.locator("#consoleOutput")).toContainText("The simulation ended while this page was disconnected");
  await expect(page.locator("#consoleOutput")).toContainText("Press Run to start again.");
  await page.screenshot({ path: "test-results/reconnect-ended.png" });
  await expect(page.locator("#redLed")).not.toHaveClass(/active/);
  await expect(page.locator("#virtualTime")).toHaveText(/^[\d.]+ (µs|ms|s)$/); // no speed of a run that is over

  await run(page);
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 120_000 });
  await expect(status(page)).toHaveText("Running");
  await page.click("#stopButton");
  await expect(status(page)).toHaveText("Stopped", { timeout: 30_000 });
  expect(errors).toEqual([]);
});
