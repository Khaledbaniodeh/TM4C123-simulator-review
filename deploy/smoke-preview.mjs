/*
 * Real Docker preview smoke: test password protection AND compiled ARM firmware
 * from the public-facing HTTP port. Requires a running preview container.
 */
import assert from "node:assert/strict";

const url = process.env.TM4C_PREVIEW_URL ?? "http://127.0.0.1:8787";
const secret = process.env.TM4C_PREVIEW_PASSWORD;
assert.ok(secret?.length >= 20, "Set TM4C_PREVIEW_PASSWORD");
const authorization = "Basic " + Buffer.from(`preview:${secret}`).toString("base64");
const headers = { authorization };
const timeout = AbortSignal.timeout(90_000);

async function post(path, body) {
  const response = await fetch(url + path, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: timeout,
  });
  assert.ok(response.ok, `POST ${path} returned ${response.status}`);
  return response.json();
}

const health = await fetch(url + "/preview-health", { signal: timeout });
assert.equal(health.status, 200, "the real backend must be ready");
assert.equal((await fetch(url + "/api/examples", { signal: timeout })).status, 401, "auth required");
assert.equal((await fetch(url + "/api/examples", {
  headers: { ...headers, origin: "https://unrelated.example" }, signal: timeout,
})).status, 403, "cross-origin blocked");

const landing = await fetch(url + "/", { headers, signal: timeout });
assert.equal(landing.status, 200);
assert.match(await landing.text(), /TM4C123 Simulator/);
const exampleResponse = await fetch(url + "/api/examples", { headers, signal: timeout });
assert.equal(exampleResponse.status, 200);
const { examples } = await exampleResponse.json();
const example = examples.find((e) => e.id === "gpiof-red-led");
assert.ok(example?.source, "example A must be available");

const build = await post("/api/build", { source: example.source });
assert.equal(build.ok, true, "real GCC must compile example A");
assert.equal(build.elf.machine, "ARM");
const started = await post("/api/sessions", { buildId: build.buildId, autoRun: true });
assert.ok(started.sessionId, "real Renode session must start");
const stream = await fetch(url + `/api/sessions/${started.sessionId}/events`, { headers, signal: timeout });
assert.equal(stream.status, 200);
let buffer = "";
let seenPf1 = false;
try {
  for await (const chunk of stream.body) {
    buffer += new TextDecoder().decode(chunk);
    let i;
    while ((i = buffer.indexOf("\n\n")) !== -1) {
      const message = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      if (!message.startsWith("data: ")) continue;
      const event = JSON.parse(message.slice(6));
      if (event.type === "simulator-event" &&
          event.event?.type === "digital-pin-changed" &&
          event.event?.pin?.pinId === "PF1" && event.event.level === 1) {
        seenPf1 = true;
        break;
      }
    }
    if (seenPf1) break;
  }
} finally {
  await stream.body.cancel().catch(() => {});
}
assert.ok(seenPf1, "real firmware must drive PF1 HIGH through Renode and SSE");
const stop = await post(`/api/sessions/${started.sessionId}/control`, { action: "stop" });
assert.equal(stop.state, "stopped");
console.log("PASS: private gateway, real ARM GCC, Renode, SSE PF1 HIGH, stop");
