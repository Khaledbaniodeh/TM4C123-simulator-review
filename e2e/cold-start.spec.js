/*
 * Opening the page while a hosted preview wakes from sleep: the host still answers 503 ("asleep") for some of the
 * page's files for a moment. The editor and the board must load without a manual refresh.
 */
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const ASLEEP = {
  status: 503,
  contentType: "application/json",
  headers: { "retry-after": "900" },
  body: JSON.stringify({ status: "asleep", message: "This app is asleep." }),
};

/** Answers the first `count` requests for `url` as a sleeping host does; returns how many requests came. */
async function asleepFor(page, url, count) {
  const seen = { requests: 0 };
  await page.route(url, (route) => {
    seen.requests += 1;
    return seen.requests <= count ? route.fulfill(ASLEEP) : route.continue();
  });
  return seen;
}

async function expectLoaded(page) {
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await expect(page.locator('.part[data-type="tm4c123gxl-launchpad"]')).toBeVisible();
  await expect(page.locator("#codeEditor")).toHaveValue(/int main\(void\)/);
  await expect(page.locator("#runButton")).toBeEnabled();
}

for (const [name, url, count] of [
  ["the application script", "**/app.js", 2],
  ["a module it imports", "**/workspace/canvas.js", 1],
  ["a style sheet", "**/styles.css", 1],
  ["the list of examples", "**/api/examples", 2],
]) {
  test(`loads by itself when ${name} is refused while the host wakes`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const seen = await asleepFor(page, url, count);
    await page.goto("/");
    await expect.poll(() => seen.requests).toBe(count + 1);
    await expectLoaded(page);
    expect(seen.requests).toBe(count + 1);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".application")).display), "styled").toBe("grid");
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem("tm4c123-simulator:reloads"))).toBeNull();
    expect(errors).toEqual([]);
  });
}

test("a host's banner above the page cannot push the toolbar out of sight", async ({ page }) => {
  await page.goto("/");
  await expectLoaded(page);
  const whole = () => page.evaluate(() => {
    scrollTo(0, 1_000);
    const box = document.querySelector("#runButton").getBoundingClientRect();
    return { scrolled: scrollY, runAt: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest("button")?.id };
  });
  expect(await whole()).toEqual({ scrolled: 0, runAt: "runButton" });
  // What blitz.cloud does to a page of the free plan: a fixed 40 px bar, and that much less height for the page.
  await page.evaluate(() => {
    const height = `${innerHeight - 40}px`;
    document.documentElement.style.setProperty("margin-top", "40px", "important");
    for (const element of [document.documentElement, document.body, document.querySelector(".application")]) {
      element.style.setProperty("height", height, "important");
    }
    const bar = document.createElement("div");
    bar.style.cssText = "position: fixed; inset: 0 0 auto; height: 40px; z-index: 2147483647";
    document.body.prepend(bar);
  });
  expect(await whole()).toEqual({ scrolled: 0, runAt: "runButton" });
});

test("gives up after 10 reloads when a file never comes, and a blocked third-party script causes none", async ({ page }) => {
  test.slow();
  // A host's or an ad blocker's script on the page is not ours to wait for.
  let blocked = 0;
  await page.route("https://blocked.example/**", (route) => {
    blocked += 1;
    return route.abort();
  });
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    const script = document.createElement("script");
    script.src = "https://blocked.example/beacon.js";
    document.body.append(script);
  }));
  let loads = 0;
  page.on("load", () => { loads += 1; });
  await page.goto("/");
  await expectLoaded(page);
  await page.waitForTimeout(2_500);
  expect(blocked).toBe(1);
  expect(loads).toBe(1);

  const seen = await asleepFor(page, "**/app.js", Infinity);
  await page.reload();
  await expect.poll(() => seen.requests, { timeout: 60_000 }).toBe(11);
  await page.waitForTimeout(2_500);
  expect(seen.requests).toBe(11);
});
