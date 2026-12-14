/*
 * Runs the UNCHANGED browser end-to-end suite (e2e/) against a running
 * private preview container, through its password gateway, instead of
 * starting the local server. The browser answers the gateway's Basic
 * challenge, as a tester's browser does after the password prompt.
 *
 *   TM4C_PREVIEW_PASSWORD=... npx playwright test -c deploy/playwright.preview.config.js
 *   (TM4C_PREVIEW_URL defaults to http://127.0.0.1:8787)
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import base from "../playwright.config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const password = process.env.TM4C_PREVIEW_PASSWORD;
if (!password || password.length < 20) {
  throw new Error("Set TM4C_PREVIEW_PASSWORD to the preview container's password.");
}

const { webServer: _localServer, ...shared } = base;

export default {
  ...shared,
  testDir: path.join(root, "e2e"),
  outputDir: path.join(root, "test-results", "preview"),
  use: {
    ...base.use,
    baseURL: process.env.TM4C_PREVIEW_URL ?? "http://127.0.0.1:8787",
    httpCredentials: { username: "preview", password },
  },
};
