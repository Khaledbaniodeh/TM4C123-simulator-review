/*
 * A program that waits for a module the simulator does not have (UART0): the
 * page says so where it can be seen, and stays usable.
 */
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const WAITS_FOR_UART0 = `#include "TM4C123.h"
int main(void)
{
    SYSCTL->RCGCUART |= 1u;
    while ((SYSCTL->PRUART & 1u) == 0u) { }
    UART0->DR = 'H';
    for (;;) { }
}
`;

test("a program that waits for UART0: the page says it is not supported, Stop works, and another program runs", async ({ page }) => {
  page.on("dialog", (dialog) => dialog.accept()); // choosing an example replaces the edited code
  const status = page.locator("#simulationStatus");
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await page.fill("#codeEditor", WAITS_FOR_UART0);
  await page.click("#runButton");
  await expect(status).toHaveText("Running");

  // The output panel opens by itself, at the message.
  const message = page.locator("#consoleOutput .console-line", { hasText: "UART0 is not supported by the simulator yet." });
  await expect(message).toHaveCount(1);
  await expect(message).toHaveAttribute("data-level", "error");
  await expect(message).toBeInViewport();
  await page.screenshot({ path: "test-results/unsupported-uart0.png" });

  // Simulated time goes on, Stop is answered, and the next program runs.
  const virtualTime = () => page.locator("#virtualTime").textContent();
  const before = await virtualTime();
  await expect.poll(virtualTime).not.toBe(before);
  await page.click("#stopButton");
  await expect(status).toHaveText("Stopped", { timeout: 15_000 });
  await page.selectOption("#exampleSelect", "gpiof-red-led");
  await page.click("#runButton");
  await expect(page.locator("#redLed")).toHaveClass(/active/);
  await page.click("#stopButton");
});
