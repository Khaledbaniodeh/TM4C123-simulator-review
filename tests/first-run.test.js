/*
 * First-run reliability: what a new user meets before the first simulation runs.
 * Paths with spaces (a Windows user name like "Jane Doe"), a busy port, a missing or damaged
 * toolchain, and download failures must either work or say what to do.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { RenodeSession, monitorPath } from "../apps/orchestrator/src/renode-session.js";
import { platformKey, repoRoot } from "../scripts/lib/tools.mjs";
import { MS, exampleSource, lastLevel, withFirmware } from "./helpers.js";

const exe = process.platform === "win32" ? ".exe" : "";

/** Runs `node args` to completion. */
function runNode(args, { cwd = repoRoot, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Sets environment variables for the duration of `fn`, then restores them. */
async function withEnv(values, fn) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

describe("paths with spaces", { timeout: 300_000 }, () => {
  it("writes them the way Renode's Monitor reads them, and rejects what it cannot read", () => {
    const file = path.join(os.tmpdir(), "Jane Doe", "TM4C123 simulator", "firmware.elf");
    const forward = path.resolve(file).split(path.sep).join("/");
    assert.equal(monitorPath(file), `@${forward.replaceAll(" ", "\\ ")}`);
    assert.doesNotMatch(monitorPath(file), /[^\\] /, "every space is escaped");
    assert.throws(() => monitorPath(path.join(os.tmpdir(), "a\tb")), /tab, a line break or ";"/);
    assert.throws(() => monitorPath(path.join(os.tmpdir(), "a;b")), /tab, a line break or ";"/);
  });

  it("runs firmware when the temporary folder has spaces: example A drives PF1 HIGH", async () => {
    const spaced = await mkdtemp(path.join(os.tmpdir(), "tm4c first run "));
    try {
      await withEnv({ TMPDIR: spaced, TEMP: spaced, TMP: spaced }, async () => {
        assert.equal(os.tmpdir(), spaced);
        await withFirmware(await exampleSource("gpiof-red-led"), async (session, firmware) => {
          assert.ok(firmware.elfPath.startsWith(spaced), "the ELF is built under the spaced folder");
          await session.runFor(10n * MS);
          assert.equal(lastLevel(session.events, "PF1"), 1);
          assert.equal(await session.pinState("F", 1), "high");
        });
      });
    } finally {
      await rm(spaced, { recursive: true, force: true });
    }
  });
});

describe("start-up failures say what to do", { timeout: 120_000 }, () => {
  it("a missing Renode is reported with its path and `npm run setup:tools`", async () => {
    const missing = path.join(os.tmpdir(), "tm4c-no-such-renode", `renode${exe}`);
    await withEnv({ TM4C_RENODE: missing }, async () => {
      await assert.rejects(
        RenodeSession.start(path.join(os.tmpdir(), "unused.elf")),
        (error) => {
          assert.match(error.message, /^Could not start Renode \(ENOENT\)/);
          assert.ok(error.message.includes(missing));
          assert.match(error.message, /npm run setup:tools/);
          return true;
        },
      );
    });
  });

  it("a port that is already in use is explained, without a stack trace, and the server exits", async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const { port } = blocker.address();
    try {
      const result = await runNode([path.join("apps", "orchestrator", "src", "server.js"), "--port", String(port)], { timeoutMs: 30_000 });
      assert.equal(result.code, 1);
      assert.match(result.stderr, new RegExp(`Port ${port} on 127\\.0\\.0\\.1 is already in use`));
      assert.match(result.stderr, /PORT=5200 npm start/);
      assert.doesNotMatch(result.stderr, /Unhandled 'error' event|\n\s+at /);
      assert.doesNotMatch(result.stdout, /running at/);
    } finally {
      blocker.close();
    }
  });
});

describe("npm run setup:tools", { timeout: 300_000 }, () => {
  // A copy of the setup script with its own tools.lock.json, served by a local HTTP server:
  // the real download, verification, extraction and repair code, without the internet.
  let root;
  let server;
  let base;
  const served = new Map();
  const lockFor = (overrides = {}) => {
    const entry = (file, extra) => ({
      version: "0.0.0-test",
      platforms: { [platformKey]: { url: `${base}/${file}`, sha256: served.get(`/${file}`)?.sha256 ?? "0".repeat(64), ...extra } },
    });
    return {
      "arm-none-eabi-gcc": entry("gcc.tar.gz", { bin: "fake-gcc/bin" }),
      renode: entry("renode.tar.gz"),
      ...overrides,
    };
  };
  const setup = async (lock, ...args) => {
    await writeFile(path.join(root, "tools.lock.json"), JSON.stringify(lock ?? lockFor(), null, 2));
    return runNode([path.join(root, "scripts", "setup-tools.mjs"), ...args], { cwd: root });
  };
  const gccExe = () => path.join(root, ".tools", "arm-none-eabi-gcc-0.0.0-test", "fake-gcc", "bin", `arm-none-eabi-gcc${exe}`);
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

  async function archive(name, files) {
    const source = path.join(root, `src-${name}`);
    for (const file of files) {
      await mkdir(path.dirname(path.join(source, file)), { recursive: true });
      await writeFile(path.join(source, file), "test executable");
    }
    const out = path.join(root, `${name}.tar.gz`);
    const result = await new Promise((resolve) => {
      spawn(tar, ["-czf", out, "-C", source, "."], { stdio: "ignore" }).on("close", resolve);
    });
    assert.equal(result, 0, "tar -czf");
    const bytes = await readFile(out);
    served.set(`/${name}.tar.gz`, { bytes, sha256: createHash("sha256").update(bytes).digest("hex") });
  }

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "tm4c-setup-test-"));
    await mkdir(path.join(root, "scripts", "lib"), { recursive: true });
    await copyFile(path.join(repoRoot, "scripts", "setup-tools.mjs"), path.join(root, "scripts", "setup-tools.mjs"));
    await copyFile(path.join(repoRoot, "scripts", "lib", "tools.mjs"), path.join(root, "scripts", "lib", "tools.mjs"));
    server = http.createServer((request, response) => {
      const file = served.get(request.url);
      response.writeHead(file ? 200 : 404).end(file?.bytes);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    await archive("gcc", [`fake-gcc/bin/arm-none-eabi-gcc${exe}`]);
    await archive("renode", [`renode_0.0.0-portable/renode${exe}`]);
    served.set("/damaged.tar.gz", { bytes: randomBytes(64 * 1024) });
  });

  after(async () => {
    server?.close();
    await rm(root, { recursive: true, force: true });
  });

  it("installs both toolchains, verified, and a second run downloads nothing", async () => {
    const first = await setup();
    assert.equal(first.code, 0, first.stderr);
    assert.equal((first.stdout.match(/\[verify\]/g) ?? []).length, 2);
    assert.ok(existsSync(gccExe()));
    const second = await setup();
    assert.equal(second.code, 0, second.stderr);
    assert.doesNotMatch(second.stdout, /\[fetch\]/);
    assert.equal((second.stdout.match(/\[ok\]/g) ?? []).length, 2);
    const check = await setup(undefined, "--check");
    assert.equal(check.code, 0);
  });

  it("finds a toolchain whose executable has gone missing and reinstalls it", async () => {
    await rm(gccExe());
    const check = await setup(undefined, "--check");
    assert.equal(check.code, 1);
    assert.match(check.stdout, /\[damaged\] arm-none-eabi-gcc 0\.0\.0-test: its executable is missing/);
    assert.match(check.stdout, /Run `npm run setup:tools` to install or repair them\./);
    const repair = await setup();
    assert.equal(repair.code, 0, repair.stderr);
    assert.match(repair.stdout, /\[damaged\][^\n]*\n\[fetch\][^\n]*gcc\.tar\.gz/);
    assert.ok(existsSync(gccExe()), "the executable is back");
    assert.match(repair.stdout, /\[ok\]      renode 0\.0\.0-test \(/, "the intact toolchain is left alone");
  });

  it("explains a download that cannot connect, without a stack trace", async () => {
    await rm(path.join(root, ".tools", "renode-0.0.0-test"), { recursive: true, force: true });
    const closed = net.createServer();
    await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address();
    await new Promise((resolve) => closed.close(resolve));
    const lock = lockFor();
    lock.renode.platforms[platformKey].url = `http://127.0.0.1:${port}/renode.tar.gz`;
    const result = await setup(lock);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /\[error\]   Could not download http:\/\/127\.0\.0\.1:\d+\/renode\.tar\.gz \(ECONNREFUSED\)\. Check the internet connection/);
    assert.match(result.stderr, /run `npm run setup:tools` again; toolchains that finished are kept/);
    assert.doesNotMatch(result.stderr, /\n\s+at |TypeError/);
    assert.match(result.stdout, /\[ok\]      arm-none-eabi-gcc/, "the finished toolchain is kept");
  });

  it("deletes a damaged download, says so, and the next run recovers", async () => {
    const lock = lockFor();
    lock.renode.platforms[platformKey].url = `${base}/damaged.tar.gz`;
    lock.renode.platforms[platformKey].sha256 = served.get("/renode.tar.gz").sha256;
    const damaged = await setup(lock);
    assert.equal(damaged.code, 1);
    assert.match(damaged.stderr, /\[error\]   The download of renode is damaged or incomplete, so it was deleted/);
    assert.doesNotMatch(damaged.stderr, /\n\s+at /);
    assert.deepEqual(await readdir(path.join(root, ".tools", "downloads")), []);
    const recovered = await setup();
    assert.equal(recovered.code, 0, recovered.stderr);
    assert.match(recovered.stdout, /\[ok\]      renode 0\.0\.0-test$/m);
  });
});
