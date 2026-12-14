# Private hosted preview (experimental, not production)

This packages the **existing, unmodified** TM4C123 Simulator and its pinned
ARM GCC 15.2.1 / Renode 1.17.0 toolchains in a Docker image. The original
orchestrator still listens only on `127.0.0.1:5123` **inside** the container.
A small password-protected HTTP gateway streams the same pages, API requests,
and SSE events to the browser.

The preview remains **single-user**: a second visitor can stop the first
visitor's run. This is **not** an anonymous/public code-execution service.
Do not publish the preview password, give it to untrusted users, or treat
the outer Docker container as a per-request sandbox. It does not replace the
isolated worker architecture in `docs/DEPLOYMENT_SECURITY.md`.

## Test locally with Docker (Linux x86-64 recommended)

```bash
docker build -f deploy/Dockerfile.preview -t tm4c123-private-preview .
docker run --rm -p 127.0.0.1:8787:8787 \
  -e PORT=8787 -e TM4C_PREVIEW_PASSWORD='REPLACE_WITH_A_PRIVATE_20_PLUS_CHARACTER_PASSWORD' \
  tm4c123-private-preview
```

Visit `http://127.0.0.1:8787/`, enter username `preview` and the password.
For a scripted end-to-end check, run `TM4C_PREVIEW_PASSWORD=... node deploy/smoke-preview.mjs`
from the host, in another shell. This compiles example A with **real** GCC,
runs **real** Renode, and verifies the PF1 HIGH event over the proxied SSE.

Docker builds require outbound access to download and checksum-verify
the pinned GCC and Renode releases. They may be relatively large. No
changes to the original local `npm start` workflow are required.

## Railway feasibility (DO NOT deploy until reviewed)

Railway can build a Dockerfile. For an eventual **private** trial, its service
would need the Dockerfile path `deploy/Dockerfile.preview`, an HTTPS domain,
the runtime variable `TM4C_PREVIEW_PASSWORD` (a long random secret, not
committed to Git), and Railway's injected `PORT`. Healthcheck:
`/preview-health`. `PORT` must differ from internal 5123.

**Do not make this publicly accessible to arbitrary visitors.** The shared
process still has one global active simulation, and compilation/execution
lack isolation, per-user identity, quotas, and abuse protection. A password
is a gate for a trusted demo, not a production security boundary.

No Railway project, paid resource, domain, or public endpoint is created by
this branch or its CI. The CI uses Docker only on the GitHub Actions runner
and binds the container to runner loopback.

### Acceptance before any external trial

- The GitHub Actions Docker job passes the real firmware + SSE smoke.
- The existing full CI remains green (no changes to core simulator).
- An actual Railway deployment build, start, streaming, and limits are
  checked separately after explicit approval and an account connection.
- Only trusted participants receive the preview password.
- The owner approves any hosting costs and external exposure.

### Scope and limitations

No changes to `apps/web`, peripherals, build flags, startup code, the
orchestrator, Renode, examples or the standard README. This preview is
not the final multi-user public deployment solution. It is an isolated
experiment for verifying that the same simulator can run behind a URL.
