/*
 * An LED toggled without a delay, a common first mistake: far more changes
 * than anyone can see. The page says so and stays usable, and a normal blink
 * runs after it.
 */
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const TOGGLE_WITHOUT_DELAY = `#include "TM4C123.h"
int main(void)
{
    SYSCTL->RCGCGPIO |= (1u << 5);
    while ((SYSCTL->PRGPIO & (1u << 5)) == 0u) { }
    GPIOF->DIR |= 2u;
    GPIOF->DEN |= 2u;
    for (;;) { GPIOF->DATA ^= 2u; }
}
`;

test("an LED toggled without a delay: the page says why, stays usable, and stops; a normal blink runs after it", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept()); // choosing an example replaces the edited code
  const status = page.locator("#simulationStatus");
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await page.fill("#codeEditor", TOGGLE_WITHOUT_DELAY);
  await page.click("#runButton");
  await expect(status).toHaveText("Running");
  await page.getByRole("tab", { name: /Console/ }).click();
  const message = page.locator("#consoleOutput .console-line", { hasText: "PF1 changes faster than the page can show" });
  await expect(message).toHaveCount(1);
  await expect(message).toHaveAttribute("data-level", "warning");

  // The page answers at once, and simulated time goes on.
  const virtualTime = () => page.locator("#virtualTime").textContent();
  const before = await virtualTime();
  await expect.poll(virtualTime).not.toBe(before);
  const grid = page.locator("#gridToggle");
  const pressed = await grid.getAttribute("aria-pressed");
  await grid.click({ timeout: 3_000 });
  await expect(grid).toHaveAttribute("aria-pressed", String(pressed !== "true"), { timeout: 1_000 });

  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 15_000 });

  // Example C on the same server: on, off, on.
  await page.selectOption("#exampleSelect", "gpiof-blink");
  await page.click("#runButton");
  for (const lit of [true, false, true]) {
    await (lit ? expect(page.locator("#redLed")) : expect(page.locator("#redLed")).not).toHaveClass(/active/);
  }
  await page.click("#stopButton");
});
