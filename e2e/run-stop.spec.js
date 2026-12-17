/*
 * Stop, then Run again at once. The session reports "stopped" on its event
 * stream before the Stop request is answered, so Run is available while that
 * answer is still on its way; when it arrives it must not end or disconnect
 * the new session. (Found in CI: showcase "6: SW1 and an external
 * pushbutton" stuck at "Stopped" when Run followed Stop within ~300 ms.)
 * The answer to the Stop request is held back here, so the timing is
 * certain; the stop itself reaches the real server at once.
 *
 * Stop while Renode still starts: it ends that start, also when the server
 * has not answered the Run request yet. The stopped run must never come back,
 * so the page and the Renode processes are watched for longer than a start takes.
 */
import { readdir, readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

test("Run right after Stop starts the new session, even while the old Stop is still being answered", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await expect(page.locator("#exampleSelect")).toHaveValue("gpiof-red-led");

  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 90_000 });
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 60_000 });

  // The server stops the session now; the page gets the HTTP answer only when released.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/sessions/*/control", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await page.click("#stopButton");
  // "stopped" arrives on the session's own event stream, and Run is available again.
  await expect(page.locator("#simulationStatus")).toHaveText("Stopped", { timeout: 30_000 });
  await expect(page.locator("#runButton")).toBeEnabled();

  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 90_000 });
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 60_000 });

  // The old Stop's answer arrives while the new session runs.
  const answered = page.waitForResponse((response) => response.url().includes("/control"));
  release();
  await answered;
  await page.unroute("**/api/sessions/*/control");

  // The new session goes on: still running, its event stream alive (virtual time advances).
  const virtualTime = () => page.locator("#virtualTime").textContent();
  const before = await virtualTime();
  await expect.poll(virtualTime, { timeout: 30_000 }).not.toBe(before);
  await expect(page.locator("#simulationStatus")).toHaveText("Running");
  await expect(page.locator("#redLed")).toHaveClass(/active/);

  // And Stop still stops it.
  await page.click("#stopButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Stopped", { timeout: 30_000 });
  expect(errors).toEqual([]);
});

/** Renode processes on this machine, also those in a container; null where there is no /proc (Windows, macOS). */
async function renodes() {
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  const commands = await Promise.all(pids.map((pid) => readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")));
  return pids.length ? commands.filter((command) => command.split("\0").includes("--disable-gui")).length : null;
}

test("a run stopped while Renode starts never comes back, and at most one Renode is left", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  const status = page.locator("#simulationStatus");
  const counted = (await renodes()) !== null;
  const left = async (count) => {
    if (counted) {
      await expect.poll(renodes, { timeout: 5_000 }).toBe(count);
    }
  };
  // Every status the page shows, also one that is gone again before a test could read it.
  await page.evaluate(() => {
    const element = document.querySelector("#simulationStatus");
    window.__statuses = [];
    new MutationObserver(() => window.__statuses.push(element.textContent)).observe(element, { childList: true, characterData: true, subtree: true });
  });

  // A normal Run and Stop, which also tells how long a start takes here.
  await page.click("#runButton");
  await expect(status).toHaveText("Starting Renode…", { timeout: 30_000 });
  const asked = Date.now();
  await expect(status).toHaveText("Running", { timeout: 90_000 });
  const startMs = Date.now() - asked;
  await left(1);
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 30_000 });
  await left(0);

  /** For longer than a start takes, the page shows only `text` and there are `count` Renode processes. */
  const stays = async (text, count) => {
    await expect(status).toHaveText(text);
    await left(count);
    await page.evaluate(() => { window.__statuses.length = 0; });
    const seen = new Set();
    for (const end = Date.now() + startMs + 3_000; Date.now() < end;) {
      seen.add(await renodes());
      await page.waitForTimeout(250);
    }
    expect([...seen]).toEqual([counted ? count : null]);
    expect((await page.evaluate(() => window.__statuses)).filter((shown) => shown !== text)).toEqual([]);
    await expect(status).toHaveText(text);
  };

  // 1. Stop before the server has answered Run: its answer is held back until Stop was pressed.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/sessions", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.click("#runButton");
  await expect(status).toHaveText("Starting Renode…");
  await left(1);
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped");
  const stopped = page.waitForResponse((response) => response.url().endsWith("/control"));
  release();
  expect((await stopped).status()).toBe(200);
  await stays("Stopped", 0);

  // 2. Stop while Renode loads.
  const started = page.waitForResponse((response) => response.url().endsWith("/api/sessions"));
  await page.click("#runButton");
  const { sessionId } = await (await started).json();
  await expect(status).toHaveText("Starting Renode…");
  await left(1);
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 5_000 });
  expect((await page.request.get(`/api/sessions/${sessionId}`)).status()).toBe(404);
  await stays("Stopped", 0);

  // 3. Run, Stop, Run at once: only the second run is left.
  await page.click("#runButton");
  await expect(status).toHaveText("Starting Renode…");
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 5_000 });
  await page.click("#runButton");
  await expect(status).toHaveText("Running", { timeout: 90_000 });
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 60_000 });
  await stays("Running", 1);
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 30_000 });
  await left(0);
});
