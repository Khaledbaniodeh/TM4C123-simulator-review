/*
 * Private Docker preview check, run from OUTSIDE a running container against
 * its public port, the way a browser reaches it:
 *
 *   - access control: password, username, cross-origin, Railway host rewrite;
 *   - the served frontend is byte-identical to apps/web in this checkout;
 *   - every bundled example compiles with the real GCC; errors come back as
 *     diagnostics;
 *   - real Renode sessions over the proxied SSE stream: PF1 output toggling,
 *     SW1 input, pause/run/reset/stop, a new run replacing the old one, and
 *     repeated clean restarts;
 *   - Stop while Renode starts, and Run again at once: at most one Renode
 *     process is in the container, and none after Stop;
 *   - a request sent 3 to 8 s after the previous one, the way a proxy sends it,
 *     is always answered;
 *   - the gateway's SSE heartbeat never splits a message and keeps an idle
 *     (paused) stream usable.
 *
 * Environment:
 *   TM4C_PREVIEW_PASSWORD           required, the container's password
 *   TM4C_PREVIEW_URL                default http://127.0.0.1:8787
 *   TM4C_PREVIEW_PUBLIC_DOMAIN      the RAILWAY_PUBLIC_DOMAIN given to the container (optional)
 *   TM4C_PREVIEW_SSE_HEARTBEAT_MS   the heartbeat interval given to the container (optional)
 *   CONTAINER                       the container's name, to count its Renode processes (optional)
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = new URL(process.env.TM4C_PREVIEW_URL ?? "http://127.0.0.1:8787");
const secret = process.env.TM4C_PREVIEW_PASSWORD;
const publicDomain = process.env.TM4C_PREVIEW_PUBLIC_DOMAIN;
const heartbeatMs = Number(process.env.TM4C_PREVIEW_SSE_HEARTBEAT_MS ?? 0);
assert.ok(secret?.length >= 20, "Set TM4C_PREVIEW_PASSWORD");

const basic = (user, pass) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
const AUTH = basic("preview", secret);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function ok(name, detail = "") {
  results.push(name);
  console.log(`ok ${results.length} - ${name}${detail ? ` (${detail})` : ""}`);
}

/** One HTTP request with full control over Host/Origin, as a browser or proxy would send. */
function send(method, urlPath, { headers = {}, body, auth = AUTH } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const request = http.request({
      hostname: base.hostname,
      port: base.port,
      method,
      path: urlPath,
      timeout: 120_000,
      headers: {
        ...(auth ? { authorization: auth } : {}),
        ...(payload ? { "content-type": "application/json", "content-length": payload.length } : {}),
        ...headers,
      },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status: response.statusCode, headers: response.headers, bytes, text: bytes.toString("utf8") });
      });
    });
    request.on("timeout", () => request.destroy(new Error(`${method} ${urlPath} timed out`)));
    request.on("error", reject);
    request.end(payload);
  });
}

/** Same-origin JSON POST, as the frontend sends it. */
async function post(urlPath, body) {
  const response = await send("POST", urlPath, { body, headers: { origin: base.origin } });
  assert.equal(response.status, 200 + (urlPath === "/api/sessions" ? 1 : 0), `POST ${urlPath}: ${response.status} ${response.text}`);
  return JSON.parse(response.text);
}

/** Opens a session's event stream and parses it strictly: every block must be a comment or one JSON message. */
function openEvents(sessionId) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      hostname: base.hostname,
      port: base.port,
      path: `/api/sessions/${sessionId}/events`,
      headers: { authorization: AUTH },
    }, (response) => {
      const stream = { response, headers: response.headers, messages: [], comments: 0, ended: false, error: null };
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", (text) => {
        buffer += text;
        let end;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (block.startsWith(":")) {
            stream.comments++;
            continue;
          }
          try {
            assert.ok(block.startsWith("data: "), `unexpected SSE block: ${block.slice(0, 120)}`);
            stream.messages.push(JSON.parse(block.slice(6)));
          } catch (error) {
            stream.error = error;
          }
        }
      });
      response.on("end", () => { stream.ended = true; });
      response.on("close", () => { stream.ended = true; });
      stream.close = () => request.destroy();
      resolve(stream);
    });
    request.on("error", reject);
  });
}

async function waitFor(stream, label, predicate, { from = 0, timeoutMs = 90_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (stream.error) {
      throw stream.error;
    }
    for (let i = from; i < stream.messages.length; i++) {
      if (predicate(stream.messages[i])) {
        return i;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}; last messages: ${JSON.stringify(stream.messages.slice(-3))}`);
    }
    await sleep(25);
  }
}

async function waitEnded(stream, label, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (!stream.ended) {
    assert.ok(Date.now() < deadline, `${label}: the event stream did not end`);
    await sleep(25);
  }
}

const pin = (pinId, level) => (message) => message.type === "simulator-event"
  && message.event?.type === "digital-pin-changed" && message.event.pin?.pinId === pinId && message.event.level === level;
const state = (name) => (message) => message.type === "session-status" && message.state === name;

async function listFiles(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFiles(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

// ---------------------------------------------------------------------------
// 1. Access control
// ---------------------------------------------------------------------------
const health = await send("GET", "/preview-health", { auth: null });
assert.equal(health.status, 200, "the real backend must be ready");
assert.equal(health.text, "ok");
ok("health check answers without credentials and reveals nothing else");

const anonymous = await send("GET", "/api/examples", { auth: null });
assert.equal(anonymous.status, 401);
assert.match(anonymous.headers["www-authenticate"] ?? "", /^Basic realm=/);
assert.equal((await send("GET", "/", { auth: null })).status, 401, "the page itself is private");
assert.equal((await send("GET", "/api/examples", { auth: basic("preview", `${secret}x`) })).status, 401);
assert.equal((await send("GET", "/api/examples", { auth: basic("admin", secret) })).status, 401);
ok("missing, wrong password and wrong username are refused (401 with a Basic challenge)");

assert.equal((await send("GET", "/api/examples", { headers: { origin: "https://unrelated.example" } })).status, 403);
assert.equal((await send("POST", "/api/build", {
  body: { source: "int main(void){return 0;}" }, headers: { origin: "https://unrelated.example" },
})).status, 403);
assert.equal((await send("POST", "/api/build", {
  body: { source: "int main(void){return 0;}" }, headers: { origin: "null" },
})).status, 403);
ok("cross-origin and opaque-origin requests are refused even with the password (403)");

// ---------------------------------------------------------------------------
// 2. The unchanged frontend
// ---------------------------------------------------------------------------
const webDir = path.join(root, "apps", "web");
const webFiles = await listFiles(webDir);
for (const file of webFiles) {
  const urlPath = "/" + path.relative(webDir, file).split(path.sep).map(encodeURIComponent).join("/");
  const served = await send("GET", urlPath);
  assert.equal(served.status, 200, `${urlPath} must be served`);
  assert.ok(served.bytes.equals(await readFile(file)), `${urlPath} must be byte-identical to the checkout`);
}
const landing = await send("GET", "/");
assert.match(landing.text, /TM4C123 Simulator/);
ok("every apps/web file is served byte-identical to this checkout", `${webFiles.length} files`);

// ---------------------------------------------------------------------------
// 3. Real GCC for every bundled example
// ---------------------------------------------------------------------------
const { examples } = JSON.parse((await send("GET", "/api/examples")).text);
const expectedIds = [];
for (const entry of await readdir(path.join(root, "examples"), { withFileTypes: true })) {
  const manifest = await readFile(path.join(root, "examples", entry.name, "example.json"), "utf8").catch(() => null);
  if (entry.isDirectory() && manifest) {
    expectedIds.push(JSON.parse(manifest).id);
  }
}
assert.deepEqual(examples.map((e) => e.id).sort(), expectedIds.sort(), "the container offers the checkout's examples");
const files = Object.fromEntries(examples.map((e) => [e.id, e.files]));
const compileMs = [];
for (const example of examples) {
  const build = await post("/api/build", { files: example.files });
  assert.equal(build.ok, true, `${example.id}: ${build.error ?? ""}`);
  assert.equal(build.elf.machine, "ARM", `${example.id} must be an ARM ELF`);
  compileMs.push(build.durationMs);
}
ok("every example compiles with the container's arm-none-eabi-gcc into an ARM ELF",
  `${examples.length} examples, ${Math.min(...compileMs)}-${Math.max(...compileMs)} ms each`);

const broken = await post("/api/build", { source: "int main(void)\n{\n    return undeclared_name;\n}\n" });
assert.equal(broken.ok, false);
const diagnostic = broken.diagnostics.find((d) => d.severity === "error");
assert.ok(diagnostic, "a compile error must come back as a diagnostic");
assert.equal(diagnostic.line, 3);
assert.match(diagnostic.message, /undeclared_name/);
ok("a compile error comes back as a GCC diagnostic with its line", `line ${diagnostic.line}: ${diagnostic.message}`);

// ---------------------------------------------------------------------------
// 4. Railway: the edge may present another Host header than the public domain
// ---------------------------------------------------------------------------
if (publicDomain) {
  const internalHost = "10.250.0.7:8080";
  const allowed = await send("POST", "/api/build", {
    body: { files: files["gpiof-red-led"] }, headers: { host: internalHost, origin: `https://${publicDomain}` },
  });
  assert.equal(allowed.status, 200, `a page from https://${publicDomain} must be accepted: ${allowed.text}`);
  assert.equal(JSON.parse(allowed.text).ok, true);
  assert.equal((await send("POST", "/api/build", {
    body: { files: files["gpiof-red-led"] }, headers: { host: internalHost, origin: "https://attacker.example" },
  })).status, 403);
  assert.equal((await send("POST", "/api/build", {
    body: { files: files["gpiof-red-led"] }, headers: { host: internalHost, origin: `http://${publicDomain}` },
  })).status, 403);
  ok("with a rewritten Host, only https://RAILWAY_PUBLIC_DOMAIN is accepted as the origin");
}

// ---------------------------------------------------------------------------
// 5. Real Renode sessions over the proxied event stream
// ---------------------------------------------------------------------------
async function startSession(id, autoRun = true) {
  const build = await post("/api/build", { files: files[id] });
  assert.equal(build.ok, true);
  const { sessionId } = await post("/api/sessions", { buildId: build.buildId, autoRun });
  return { sessionId, stream: await openEvents(sessionId) };
}
const control = (sessionId, action) => post(`/api/sessions/${sessionId}/control`, { action });

// Blink: PF1 toggles, so firmware runs and virtual time advances.
const started = performance.now();
const blink = await startSession("gpiof-blink");
assert.match(blink.stream.headers["content-type"], /^text\/event-stream/);
assert.match(blink.stream.headers["cache-control"], /no-transform/);
let at = await waitFor(blink.stream, "PF1 HIGH", pin("PF1", 1));
const firstHighMs = Math.round(performance.now() - started);
at = await waitFor(blink.stream, "PF1 LOW", pin("PF1", 0), { from: at });
at = await waitFor(blink.stream, "PF1 HIGH again", pin("PF1", 1), { from: at });
ok("gpiof-blink: Renode drives PF1 HIGH, LOW, HIGH through the gateway", `first HIGH ${firstHighMs} ms after Run`);

assert.equal((await control(blink.sessionId, "pause")).state, "paused");
const pausedAt = blink.stream.messages.length;
assert.equal((await control(blink.sessionId, "run")).state, "running");
await waitFor(blink.stream, "PF1 change after resume", (m) => pin("PF1", 0)(m) || pin("PF1", 1)(m), { from: pausedAt });
ok("pause and run");

const beforeReset = blink.stream.messages.length;
await control(blink.sessionId, "reset");
at = await waitFor(blink.stream, "mcu-reset", (m) => m.type === "mcu-reset", { from: beforeReset });
await waitFor(blink.stream, "PF1 HIGH after reset", pin("PF1", 1), { from: at });
ok("reset restarts the firmware (mcu-reset, then PF1 HIGH again)");

assert.equal((await control(blink.sessionId, "stop")).state, "stopped");
await waitEnded(blink.stream, "stop");
assert.equal((await send("GET", `/api/sessions/${blink.sessionId}/events`)).status, 404);
ok("stop ends the event stream and forgets the session");

// SW1 input: the firmware polls PF4 and mirrors it on PF1.
const sw1 = await startSession("sw1-red-led");
await waitFor(sw1.stream, "running", state("running"));
await sleep(300);
const beforePress = sw1.stream.messages.length;
await post(`/api/sessions/${sw1.sessionId}/input`, { input: "SW1", pressed: true });
at = await waitFor(sw1.stream, "PF1 HIGH while SW1 is held", pin("PF1", 1), { from: beforePress });
await post(`/api/sessions/${sw1.sessionId}/input`, { input: "SW1", pressed: false });
await waitFor(sw1.stream, "PF1 LOW after release", pin("PF1", 0), { from: at });
ok("sw1-red-led: holding SW1 lights PF1, releasing turns it off");

// A new Run replaces the running one (the preview is single-user).
const replacement = await startSession("gpiof-red-led");
await waitEnded(sw1.stream, "replaced session");
await waitFor(replacement.stream, "PF1 HIGH in the new session", pin("PF1", 1));
assert.equal((await control(replacement.sessionId, "stop")).state, "stopped");
await waitEnded(replacement.stream, "stop");
ok("a new Run ends the previous run's stream (one simulation at a time)");

const restartMs = [];
for (let cycle = 1; cycle <= 5; cycle++) {
  const t0 = performance.now();
  const run = await startSession("gpiof-red-led");
  await waitFor(run.stream, `PF1 HIGH in cycle ${cycle}`, pin("PF1", 1));
  assert.equal((await control(run.sessionId, "stop")).state, "stopped");
  await waitEnded(run.stream, `cycle ${cycle}`);
  restartMs.push(Math.round(performance.now() - t0));
}
ok("five consecutive compile, Run, PF1 HIGH, Stop cycles", `${restartMs.join(", ")} ms`);

// Stop while Renode starts. Until then the server had no process to end, and the run went on unseen.
const renodes = () => (process.env.CONTAINER
  ? execFileSync("docker", ["top", process.env.CONTAINER, "-eo", "pid,args"], { encoding: "utf8" }).split("\n").filter((line) => line.includes("--disable-gui")).length
  : null);
const counts = [];
const early = await startSession("gpiof-red-led");
await sleep(1_000);
counts.push(renodes());
assert.equal((await control(early.sessionId, "stop")).state, "stopped");
counts.push(renodes());
const again = await startSession("gpiof-red-led");
await sleep(1_000);
await control(again.sessionId, "stop");
const final = await startSession("gpiof-red-led");
await waitFor(final.stream, "PF1 HIGH after Run, Stop, Run", pin("PF1", 1));
counts.push(renodes());
assert.equal((await control(final.sessionId, "stop")).state, "stopped");
await waitEnded(final.stream, "stop");
counts.push(renodes());
if (process.env.CONTAINER) {
  assert.deepEqual(counts, [1, 0, 1, 0]);
}
ok("Stop while Renode starts ends it, and Run, Stop, Run leaves one", `Renode processes: ${counts.join(", ")}`);

// ---------------------------------------------------------------------------
// 6. Heartbeat on an idle stream (CPU halted at reset, so no events)
// ---------------------------------------------------------------------------
if (heartbeatMs) {
  const idle = await startSession("gpiof-red-led", false);
  await waitFor(idle.stream, "paused at reset", state("paused"));
  const comments = idle.stream.comments;
  const messages = idle.stream.messages.length;
  await sleep(heartbeatMs * 3 + 500);
  assert.ok(idle.stream.comments - comments >= 2, `expected heartbeats, got ${idle.stream.comments - comments}`);
  assert.equal(idle.stream.ended, false);
  assert.equal((await control(idle.sessionId, "run")).state, "running");
  await waitFor(idle.stream, "PF1 HIGH after idle", pin("PF1", 1), { from: messages });
  assert.equal((await control(idle.sessionId, "stop")).state, "stopped");
  await waitEnded(idle.stream, "idle stop");
  ok("an idle stream gets SSE comments, stays open and still delivers events", `${idle.stream.comments} comments`);
}

// ---------------------------------------------------------------------------
// 7. Idle connections: a hosting proxy keeps its connections to the gateway and reuses them
// ---------------------------------------------------------------------------
/** One connection, kept open the way a proxy does unless the answer says "close". ask() resolves to the status, or to "closed". */
function keptConnection() {
  const socket = net.connect(Number(base.port), base.hostname);
  let received = "";
  let answer = null;
  let reusable = true;
  const closed = new Promise((resolve) => socket.on("error", () => {}).on("close", () => resolve("closed")));
  socket.setEncoding("latin1").on("data", (text) => {
    received += text;
    if (received.endsWith("\r\n0\r\n\r\n")) { // the simulator's JSON comes in chunks; this is the last one
      reusable = !/^connection: close\r$/im.test(received);
      answer(Number(received.slice(9, 12)));
      received = "";
    }
  });
  return {
    ask() { // a Stop for a run that does not exist: the simulator itself answers 404
      const body = '{"action":"stop"}';
      const answered = new Promise((resolve) => { answer = resolve; });
      socket.write(`POST /api/sessions/none/control HTTP/1.1\r\nHost: ${base.host}\r\nAuthorization: ${AUTH}\r\n`
        + `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`);
      return Promise.race([answered, closed, sleep(10_000).then(() => "no answer")]);
    },
    reusable: () => reusable,
    close: () => socket.destroy(),
  };
}
const idleMs = Array.from({ length: 64 }, (_, index) => 3_000 + index * 80);
const answers = await Promise.all(idleMs.map(async (ms) => {
  let connection = keptConnection();
  const first = await connection.ask();
  await sleep(ms);
  if (!connection.reusable()) {
    connection.close();
    connection = keptConnection();
  }
  const second = await connection.ask();
  connection.close();
  return { ms, first, second };
}));
assert.deepEqual(answers.filter(({ first, second }) => first !== 404 || second !== 404), []);
ok("a proxy's next request after 3 to 8 s is always answered", `${answers.length} gaps, 80 ms apart`);

console.log(`PASS: ${results.length} preview checks (real GCC, real Renode, proxied SSE)`);
