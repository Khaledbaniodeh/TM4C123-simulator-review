/*
 * Password-protected, ONE-USER Docker preview gateway.
 *
 * The original orchestrator remains unchanged, bound to 127.0.0.1:5123.
 * This process forwards same-origin requests and streams SSE unchanged.
 * NOT a production public multi-user server: the backend has one active
 * simulation and the compiler/firmware processes are not sandboxed per user.
 */
import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import process from "node:process";

const INTERNAL_PORT = 5123;
const port = Number(process.env.PORT ?? 8080);
const password = process.env.TM4C_PREVIEW_PASSWORD ?? "";
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === INTERNAL_PORT) {
  console.error("Set PORT to a valid port different from 5123.");
  process.exit(1);
}
if (password.length < 20) {
  console.error("TM4C_PREVIEW_PASSWORD must be set to a secret of at least 20 characters.");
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
    return (origin.protocol === "https:" || origin.protocol === "http:")
      && origin.host.toLowerCase() === request.headers.host.toLowerCase();
  } catch {
    return false;
  }
}

function respond(response, status, message, headers = {}) {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(message);
}

const inner = spawn(process.execPath, ["apps/orchestrator/src/server.js", "--port", String(INTERNAL_PORT)], {
  cwd: process.cwd(),
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(INTERNAL_PORT) },
  stdio: "inherit",
});
let closing = false;
inner.on("exit", (code, signal) => {
  if (!closing) {
    console.error("Simulator backend exited:", code ?? signal);
    process.exit(1);
  }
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
    response.writeHead(upstreamResponse.statusCode ?? 502, {
      ...upstreamResponse.headers,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    upstreamResponse.pipe(response);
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
