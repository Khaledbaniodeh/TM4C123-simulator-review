# Private hosted preview (experimental, not production)

This packages the **existing, unmodified** TM4C123 Simulator and its pinned
ARM GCC 15.2.1 / Renode 1.17.0 toolchains in a Docker image. The original
orchestrator still listens only on `127.0.0.1:5123` **inside** the container.
A small password-protected HTTP gateway (`deploy/preview-proxy.mjs`) streams
the same pages, API requests and server-sent events (SSE) to the browser.

The preview remains **single-user**: there is one simulation at a time, and a
second visitor's Run ends the first visitor's run. This is **not** an
anonymous/public code-execution service. Do not publish the preview
password, give it to untrusted users, or treat the outer Docker container as
a per-request sandbox. It does not replace the isolated worker architecture
in `docs/DEPLOYMENT_SECURITY.md`.

## What the gateway adds, and nothing else

| Behaviour | Why |
| --- | --- |
| HTTP Basic login, username `preview`, password from `TM4C_PREVIEW_PASSWORD` (at least 20 characters) | Only trusted testers can reach the page, the API and the event stream. `/preview-health` is open and only answers `ok`. |
| Rejects requests whose `Origin` is another site (403) | A page on another site cannot use a tester's cached login. `https://$RAILWAY_PUBLIC_DOMAIN` is accepted even if Railway's edge hands the container a different `Host`. |
| Rewrites `Host`/`Origin` to `127.0.0.1:5123` towards the backend | The orchestrator's own local-only checks stay unchanged. |
| An SSE comment (`: keep-alive`) every `TM4C_PREVIEW_SSE_HEARTBEAT_MS` (default 20 000 ms), only between whole messages | Railway closes HTTP streams after 5 minutes without data, and the frontend treats a closed stream as a lost simulation. Browsers ignore SSE comments. |
| `Cache-Control: no-store, no-transform` and `X-Accel-Buffering: no` on event streams | Intermediaries must neither compress nor buffer the stream. |
| `Connection: close` on every answer | The gateway would otherwise close idle connections after 6 s (Node's default). A hosting proxy that reused one at that moment answered 502. |
| Does not pass the password to the simulator, GCC or Renode processes | They never need it. |

## What CI proves (`.github/workflows/preview-container.yml`)

Every push to `feat/hosted-preview-container` builds the image on a GitHub
runner and, with the container bound to the runner's loopback only:

1. runs the repository's Node test suite **inside the image** (its GCC,
   Renode and Node), except `tests/publish-screenshots.test.js`, which tests
   the CI screenshot publisher and needs `git`;
2. starts the container with Railway-like limits: 1 GB RAM without
   swap, 2 vCPU, an injected `PORT` and a `RAILWAY_PUBLIC_DOMAIN`;
3. runs `deploy/smoke-preview.mjs` from outside the container: login and
   origin rules (including a rewritten `Host`), every `apps/web` file served
   byte-identical to the checkout, every example compiled by the real GCC,
   a compile error returned as a diagnostic, Renode driving PF1 through the
   proxied SSE stream (blink, pause, run, reset, stop), SW1 input, a new Run
   replacing the old one, five restart cycles, heartbeats on an idle
   stream, and requests sent 3 to 8 s after the previous one, the way a
   proxy sends them;
4. runs the **unchanged** browser suite (`e2e/`) in Chromium through the
   password gateway (`deploy/playwright.preview.config.js`), with a 2 s
   heartbeat so every stream carries comments;
5. records image size, idle and peak memory, leftover processes and zombies,
   and checks that `docker stop` (SIGTERM) exits cleanly.

The full `CI` workflow (Node and browser suites on the runner itself) also
runs on every push to this branch.

Measured on commit 4630cc2, 1 GB / 2 vCPU job ([run 49483477017](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/runs/49483477017);
that run's 512 MB job failed, see below):

| Measurement | Result |
| --- | --- |
| Image size | 1556 MiB on 32da467, same Dockerfile (Railway Trial limit: 4 GB) |
| Node suite inside the image | 178 of 178 passed |
| Gateway, GCC, Renode and SSE checks | 15 of 15 passed |
| Browser suite through the gateway, 1 GB / 2 vCPU | 141 of 141 passed in 6.9 min, using 0.7 vCPU and 337 MiB on average |
| Memory | 29 MiB idle after start; peak 757 MiB over the whole run (cgroup peak, includes file cache); no OOM kills |
| After the run | no zombie processes, no Renode left running; `docker stop` exited with code 0 in 122 ms |

## Deploy a private preview on Railway (only after the owner approves)

Nothing in this branch creates a Railway project, a domain or any paid
resource. These are the manual steps for the owner.

**The container needs 1 GB of memory.** At 512 MB / 1 vCPU the login and GCC
work, but Renode is killed for lack of memory on the first Run
([run 49483477017](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/runs/49483477017)).

**Plan and cost** ([plans](https://docs.railway.com/pricing/plans),
[Trial and Free](https://docs.railway.com/pricing/free-plan), read 2026-12-15):

| Plan | Price | Fits? |
| --- | --- | --- |
| Trial (new accounts, 30 days) | $0, no card, one-time $5 credit | Only if one replica really gets 1 GB: the docs say "1 GB of RAM", but the plan table's limits cover two replicas. Check *Settings* -> *Deploy* -> *Replica Limits* before relying on it. |
| Free (after the Trial) | $0 | **No**: 0.5 GB |
| Hobby | $5/month including $5 of usage | Yes: 8 GB per replica |

Usage is billed at $10 per GB-month of memory and $20 per vCPU-month; builds
are free. Estimated from the CI measurements: about $0.50 a month idle
(about 50 MiB), $0.02-0.04 per hour of active simulation, and at most $0.07
per hour with 1 GB and 2 vCPU fully used. The simulator itself ends a run
after 30 minutes. On Hobby, also set a usage *Hard limit* in the workspace
settings.

1. **Create the project.** In Railway: *New Project* → *Deploy from GitHub
   repo*. When the Railway GitHub App asks for access, choose *Only select
   repositories* → `TM4C123-simulator`. Railway may immediately start a
   first deployment from the default branch (`main`). Services get no public
   domain automatically, so it is not reachable; cancel it under
   *Deployments* and apply the settings below before deploying.
2. **Deploy the preview branch, not `main`.** Service → *Settings* →
   *Source*: branch `feat/hosted-preview-container`. Turn on **Wait for CI**,
   so a commit deploys only after its GitHub Actions workflows (the full
   `CI` and this preview parity job) have passed.
3. **Variables** (Service → *Variables*):

   | Name | Value |
   | --- | --- |
   | `RAILWAY_DOCKERFILE_PATH` | `deploy/Dockerfile.preview` |
   | `PORT` | `8080` |
   | `TM4C_PREVIEW_PASSWORD` | a new random secret, 20+ characters (see below), never committed |

   Generate the password on your own PC, for example in PowerShell:

   ```powershell
   $b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString('x2') })
   ```

   Do not set `TM4C_PREVIEW_SSE_HEARTBEAT_MS` (the 20 s default is meant for
   Railway). Railway provides `RAILWAY_PUBLIC_DOMAIN` itself.
4. **Deploy settings** (Service → *Settings* → *Deploy*):
   *Healthcheck Path* `/preview-health`; *Restart Policy* `On Failure`;
   keep **one** replica in **one** region, the one closest to the testers
   (the simulator keeps its single session in memory). Leave *Serverless* (app sleeping) off for the first
   test; it can save cost later.
5. **Domain.** *Settings* → *Networking* → *Generate Domain*, target port
   **8080** (the container also listens on 127.0.0.1:5123 internally; never
   choose that one).
6. **Deploy** (*Deploy Latest Commit*). The build log should show the image
   built from `deploy/Dockerfile.preview`, `[verify] sha256 …` and `[ok]` for
   arm-none-eabi-gcc 15.2.1-1.1 and Renode 1.17.0; the deploy log should show
   `TM4C123 private Docker preview listening on port 8080` and the healthcheck
   passing.
7. **Open** `https://<name>.up.railway.app/`. The browser asks for a login:
   user `preview`, the password from step 3. Share the URL and password only
   privately with trusted testers. To revoke access, change the password
   variable (Railway redeploys). To stop all cost, delete the service.

### Acceptance checks on the real Railway URL

These need the real deployment; CI cannot prove them:

- [ ] Login prompt appears; a wrong password is refused.
- [ ] Example A (PF1 red LED) runs: the LED lights and the status shows Running.
- [ ] Example C blinks; Pause, Run, Reset and Stop behave as locally.
- [ ] SW1 (example D), an external LED and button (F), the LCD (L) and the
      potentiometer ADC (M) work.
- [ ] A run left **paused for 6+ minutes** still responds afterwards (heartbeat
      versus Railway's 5-minute idle limit).
- [ ] A run of about 10 minutes stays connected (Railway's 15-minute cap is
      below).
- [ ] Railway's *Metrics* tab: memory stays well under the plan limit while
      compiling and running.
- [ ] A redeploy (push a commit) returns the service after the healthcheck.

## Known limits

- **15 minutes per Run.** Railway closes any HTTP request after 15 minutes,
  even with data flowing, so one continuous Run longer than that ends with
  "Lost the event stream from the simulator."; press Run again. Removing this
  limit needs a reconnecting event stream in the frontend, which is out of
  scope for this preview branch.
- **One user at a time.** A second tester's Run stops the first tester's run.
- **Speed** is the same as locally on similar CPU (polling loops run slower
  than real time; see `docs/PERFORMANCE.md`), but Railway's shared vCPU may be
  slower than a laptop.
- **No isolation per user.** GCC and Renode run as the container's
  unprivileged `node` user with the simulator's own time and size limits.
  Only trusted testers may have the password.

## Run the container yourself (Linux x86-64, optional)

```bash
docker build -f deploy/Dockerfile.preview -t tm4c123-private-preview .
docker run --rm -p 127.0.0.1:8787:8787 \
  -e PORT=8787 -e TM4C_PREVIEW_PASSWORD='REPLACE_WITH_A_PRIVATE_20_PLUS_CHARACTER_PASSWORD' \
  tm4c123-private-preview
```

Open `http://127.0.0.1:8787/` and log in as `preview`. In another shell,
`TM4C_PREVIEW_PASSWORD=... node deploy/smoke-preview.mjs` runs the gateway,
GCC, Renode and SSE checks, and
`TM4C_PREVIEW_PASSWORD=... npx playwright test -c deploy/playwright.preview.config.js`
runs the browser suite against the container. Docker builds download and
checksum-verify the pinned GCC and Renode releases.

### Scope

No changes to `apps/`, peripherals, build flags, startup code, the
orchestrator, Renode, examples, tests or the standard README. This preview
is not the final multi-user public deployment.
