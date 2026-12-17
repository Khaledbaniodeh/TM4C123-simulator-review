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
 * has not answered the Run request yet.
 */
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

test("Stop while Renode starts ends that run, even before Run is answered, and Run works again", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  const status = page.locator("#simulationStatus");

  // Before the server has answered Run: its answer is held back until Stop was pressed.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/sessions", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  await page.click("#runButton");
  await expect(status).toHaveText("Starting Renode…", { timeout: 30_000 });
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped");
  const answered = page.waitForResponse((response) => response.url().endsWith("/api/sessions"));
  const stopped = page.waitForResponse((response) => response.url().endsWith("/control"));
  release();
  const { sessionId } = await (await answered).json();
  expect((await stopped).status()).toBe(200);
  expect((await page.request.get(`/api/sessions/${sessionId}`)).status()).toBe(404);
  await expect(page.locator("#runButton")).toBeEnabled();
  await expect(status).toHaveText("Stopped");

  // After it has, while Renode loads.
  await page.click("#runButton");
  await expect(status).toHaveText("Starting Renode…");
  await expect(page.locator("#consoleOutput")).toContainText("Starting Renode");
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 5_000 });

  // Run again at once.
  await page.click("#runButton");
  await expect(status).toHaveText("Running", { timeout: 90_000 });
  await expect(page.locator("#redLed")).toHaveClass(/active/, { timeout: 60_000 });
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 30_000 });
});
