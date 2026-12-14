#!/usr/bin/env node
/*
 * Installs the pinned, project-local toolchains listed in tools.lock.json
 * into .tools/. Nothing is installed system-wide and no elevation is needed.
 *
 *   node scripts/setup-tools.mjs            # install everything missing or damaged
 *   node scripts/setup-tools.mjs --check    # report status only
 *
 * Every archive is verified against its pinned SHA-256 before extraction.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { installedExecutable, platformKey, toolsDir, lock } from "./lib/tools.mjs";

const checkOnly = process.argv.includes("--check");

/** A failure explained for the person running the command (printed without a stack trace). */
class SetupError extends Error {}

const reason = (error) => error.cause?.code ?? error.cause?.message ?? error.code ?? error.message;

async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function download(url, dest) {
  let response;
  try {
    response = await fetch(url, { redirect: "follow" });
  } catch (error) {
    throw new SetupError(`Could not download ${url} (${reason(error)}). `
      + "Check the internet connection, and any proxy or firewall that blocks github.com.");
  }
  if (!response.ok || !response.body) {
    throw new SetupError(`Download failed (HTTP ${response.status}) for ${url}`);
  }
  const partial = `${dest}.partial`;
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
  } catch (error) {
    await rm(partial, { force: true });
    if (error.code === "ENOSPC") {
      throw error;
    }
    throw new SetupError(`The download of ${url} was interrupted (${reason(error)}).`);
  }
  await rename(partial, dest);
}

function extract(archive, destination) {
  // bsdtar (Windows 10+ System32\tar.exe) and GNU tar (Linux) both handle
  // .tar.gz; only bsdtar handles .zip, so use it explicitly on Windows.
  const tar = process.platform === "win32"
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  const result = spawnSync(tar, ["-xf", archive, "-C", destination], { stdio: "inherit" });
  if (result.error) {
    throw new SetupError(`Could not run ${tar} (${result.error.code}) to extract ${archive}.`);
  }
  if (result.status !== 0) {
    throw new SetupError(`Extracting ${archive} failed (see the tar messages above; a full disk is the usual cause). `
      + "The verified archive is kept, so the next run does not download it again.");
  }
}

async function install(name) {
  const entry = lock[name];
  const spec = entry.platforms[platformKey];
  if (!spec) {
    throw new SetupError(`${name} has no pinned build for ${platformKey}. Supported: ${Object.keys(entry.platforms).join(", ")}.`);
  }

  const installDir = path.join(toolsDir, `${name}-${entry.version}`);
  const marker = path.join(installDir, ".installed");
  if (existsSync(marker)) {
    if (installedExecutable(name)) {
      console.log(`[ok]      ${name} ${entry.version} (${installDir})`);
      return;
    }
    // Completed once, but its executable is gone (deleted, or quarantined by antivirus software).
    console.log(`[damaged] ${name} ${entry.version}: its executable is missing from ${installDir}`);
  } else if (checkOnly) {
    console.log(`[missing] ${name} ${entry.version}`);
  }
  if (checkOnly) {
    process.exitCode = 1;
    return;
  }

  const downloads = path.join(toolsDir, "downloads");
  await mkdir(downloads, { recursive: true });
  const archive = path.join(downloads, path.basename(new URL(spec.url).pathname));

  if (!existsSync(archive)) {
    console.log(`[fetch]   ${spec.url}`);
    await download(spec.url, archive);
  }

  const actual = await sha256(archive);
  if (actual !== spec.sha256) {
    await rm(archive, { force: true });
    throw new SetupError(`The download of ${name} is damaged or incomplete, so it was deleted:\n`
      + `          ${archive}\n          expected sha256 ${spec.sha256}\n          actual   sha256 ${actual}`);
  }
  console.log(`[verify]  sha256 ${actual}`);

  await rm(installDir, { recursive: true, force: true });
  await mkdir(installDir, { recursive: true });
  console.log(`[extract] ${installDir}`);
  extract(archive, installDir);
  await writeFile(marker, `${entry.version}\n${spec.sha256}\n`);
  await rm(archive, { force: true });
  console.log(`[ok]      ${name} ${entry.version}`);
}

try {
  await mkdir(toolsDir, { recursive: true });
  for (const name of Object.keys(lock).filter((key) => !key.startsWith("$"))) {
    await install(name);
  }
  if (checkOnly && process.exitCode) {
    console.log("Run `npm run setup:tools` to install or repair them.");
  }
} catch (error) {
  const message = error instanceof SetupError
    ? error.message
    : error.code === "ENOSPC"
      ? `Not enough free disk space in ${toolsDir}. See "Disk space" in the README's Quick start.`
      : null;
  if (!message) {
    throw error;
  }
  console.error(`[error]   ${message}`);
  console.error("          Fix the cause, then run `npm run setup:tools` again; toolchains that finished are kept.");
  process.exitCode = 1;
}
