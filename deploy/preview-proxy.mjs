/*
 * Password-protected, ONE-USER Docker preview gateway.
 *
 * The original orchestrator remains unchanged, bound to 127.0.0.1:5123.
 * This process forwards same-origin requests and streams SSE unchanged.
 * NOT a production public multi-user server: the backend has one active
 * simulation and the compiler/firmware processes are not sandboxed per user.
 *
 * Hosting proxies close event streams that carry no data for a while
 * (Railway: 5 minutes), and the unchanged frontend treats a closed stream as
 * a lost simulation. The gateway therefore adds SSE comment lines, which
 * EventSource ignores, between whole messages while a stream is open.
 *
 * Every answer ends its connection ("connection: close"). Kept open, an idle
 * connection is closed here after 6 s, and a hosting proxy that sends the
 * next request on it at that moment answers 502 in our place.
 */
import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import process from "node:process";

const INTERNAL_PORT = 5123;
const port = Number(process.env.PORT ?? 8080);
const password = process.env.TM4C_PREVIEW_PASSWORD ?? "";
const heartbeatMs = Number(process.env.TM4C_PREVIEW_SSE_HEARTBEAT_MS ?? 20_000);
// Railway provides the service's public domain; its edge may hand the
// container a different Host header (the original is in X-Forwarded-Host).
const publicHosts = new Set([process.env.RAILWAY_PUBLIC_DOMAIN]
  .filter(Boolean).map((host) => host.toLowerCase()));
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === INTERNAL_PORT) {
  console.error("Set PORT to a valid port different from 5123.");
  process.exit(1);
}
if (password.length < 20) {
  console.error("TM4C_PREVIEW_PASSWORD must be set to a secret of at least 20 characters.");
  process.exit(1);
}
if (!Number.isInteger(heartbeatMs) || heartbeatMs < 1000 || heartbeatMs > 240_000) {
  console.error("TM4C_PREVIEW_SSE_HEARTBEAT_MS must be an integer from 1000 to 240000.");
  process.exit(1);
}
const secretHash = createHash("sha256").update(password).digest();

function authenticated(request) {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/.exec(request.headers.authorization ?? "");
  if (!match) return false;
  try {
    const credentials = Buffer.from(match[1], "base64").toString("utf8");
    const delimiter = credentials.indexOf(":");
    if (credentials.slice(0, delimiter) !== "preview") return false;
    const candidateHash = createHash("sha256").update(credentials.slice(delimiter + 1)).digest();
    return timingSafeEqual(secretHash, candidateHash);
  } catch {
    return false;
  }
}

function sameOrigin(request) {
  if (!request.headers.host) return false;
  if (!request.headers.origin) return true;
  try {
    const origin = new URL(request.headers.origin);
    const host = origin.host.toLowerCase();
    return ((origin.protocol === "https:" || origin.protocol === "http:")
        && host === request.headers.host.toLowerCase())
      || (origin.protocol === "https:" && publicHosts.has(host));
  } catch {
    return false;
  }
}

function respond(response, status, message, headers = {}) {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    connection: "close",
    ...headers,
  });
  response.end(message);
}

// The simulator, GCC and Renode never need the preview password.
const { TM4C_PREVIEW_PASSWORD: _secret, ...innerEnv } = process.env;
const inner = spawn(process.execPath, ["apps/orchestrator/src/server.js", "--port", String(INTERNAL_PORT)], {
  cwd: process.cwd(),
  env: { ...innerEnv, HOST: "127.0.0.1", PORT: String(INTERNAL_PORT) },
  stdio: "inherit",
});
let closing = false;
inner.on("exit", (code, signal) => {
  if (!closing) {
    console.error("Simulator backend exited:", code ?? signal);
    process.exit(1);
  }
  // Shutting down: the backend has stopped Renode and removed its files.
  process.exit(0);
});

function upstreamHealth(response) {
  const check = http.get({
    hostname: "127.0.0.1",
    port: INTERNAL_PORT,
    path: "/api/health",
    timeout: 3000,
  }, (upstream) => {
    upstream.resume();
    respond(response, upstream.statusCode === 200 ? 200 : 503,
      upstream.statusCode === 200 ? "ok" : "backend not ready");
  });
  check.on("timeout", () => check.destroy());
  check.on("error", () => respond(response, 503, "backend not ready"));
}

/**
 * Writes an SSE comment every `heartbeatMs`, but only when the bytes
 * forwarded so far end with a blank line, so a comment never lands inside
 * a message. The orchestrator's messages are single-line JSON, so a blank
 * line marks the end of a message exactly.
 */
function keepStreamAlive(upstreamResponse, response) {
  let tail = Buffer.from("\n\n");
  upstreamResponse.on("data", (chunk) => {
    tail = Buffer.concat([tail, chunk]).subarray(-2);
  });
  const timer = setInterval(() => {
    if (!response.writableEnded && !response.destroyed && tail[0] === 0x0a && tail[1] === 0x0a) {
      response.write(": keep-alive\n\n");
    }
  }, heartbeatMs);
  const stop = () => clearInterval(timer);
  response.on("close", stop);
  response.on("finish", stop);
  upstreamResponse.on("close", stop);
}

const gateway = http.createServer((request, response) => {
  if (request.method === "GET" && request.url === "/preview-health") {
    return upstreamHealth(response);
  }
  if (!sameOrigin(request)) {
    return respond(response, 403, "Cross-origin requests are not allowed.");
  }
  if (!authenticated(request)) {
    return respond(response, 401, "Private preview: enter your access credentials.", {
      "www-authenticate": 'Basic realm="TM4C123 private preview", charset="UTF-8"',
    });
  }
  // Keep the core server's local-only Host/Origin validation intact.
  const headers = { ...request.headers, host: `127.0.0.1:${INTERNAL_PORT}` };
  delete headers.authorization;
  delete headers["x-forwarded-for"];
  delete headers["x-forwarded-host"];
  delete headers["x-forwarded-proto"];
  if (headers.origin) headers.origin = `http://127.0.0.1:${INTERNAL_PORT}`;

  const upstream = http.request({
    hostname: "127.0.0.1",
    port: INTERNAL_PORT,
    method: request.method,
    path: request.url,
    headers,
  }, (upstreamResponse) => {
    const eventStream = /^text\/event-stream\b/i.test(upstreamResponse.headers["content-type"] ?? "");
    response.writeHead(upstreamResponse.statusCode ?? 502, {
      ...upstreamResponse.headers,
      connection: "close",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // Intermediaries must not compress or buffer the event stream.
      ...(eventStream ? { "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } : {}),
    });
    upstreamResponse.pipe(response);
    if (eventStream) {
      response.flushHeaders();
      keepStreamAlive(upstreamResponse, response);
    }
  });
  upstream.on("error", () => {
    if (!response.headersSent) respond(response, 502, "Simulator backend unavailable.");
    else response.destroy();
  });
  request.on("aborted", () => upstream.destroy());
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
});
gateway.on("error", (error) => {
  console.error("Preview gateway could not listen:", error.message);
  inner.kill("SIGTERM");
  process.exit(1);
});
gateway.listen(port, "0.0.0.0", () => {
  console.log(`TM4C123 private Docker preview listening on port ${port}; original simulator bound to loopback.`);
});
function stop() {
  if (closing) return;
  closing = true;
  gateway.close();
  inner.kill("SIGTERM");
  setTimeout(() => process.exit(0), 10000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
