# Spec: CodeRelay MVP

## Assumptions

1. The first release is a single-user mobile PWA, not a native iOS or Android app.
2. A Windows PC stays online and runs Codex, CodeRelay, local development services, and `cloudflared`.
3. The existing Codex custom model provider and third-party API credential remain the model transport.
4. Official ChatGPT Remote is optional and currently unavailable because the host is not signed in to an official ChatGPT account/workspace.
5. One CodeRelay instance controls one configured workspace root. Additional projects use additional instances or a later workspace picker.
6. The user will provide the Cloudflare zone, Access team domain, application audience, and final hostnames during deployment.

## Objective

Build a Cloudflare-protected mobile control surface for the local Codex CLI with structured parity for the core desktop conversation workflow:

- list, create, resume, and read Codex threads;
- send prompts, steer active turns, and interrupt work;
- reference workspace files and attach local images;
- render links, plans, command output, diffs, and structured thread items;
- answer command, file-change, and user-input approval requests;
- survive phone network changes by reconnecting and replaying recent events;
- expose explicitly allowlisted loopback development services through preview subdomains.

Claude Code support is an adapter milestone after the Codex path is stable because Claude Code is not installed on the host and its official Remote requires claude.ai subscription authentication.

## Tech Stack

- Node.js 22, ECMAScript modules, and built-in `node:test`.
- Codex `app-server` over JSONL stdio. The experimental public WebSocket listener is not exposed.
- HTTP REST for requests and Server-Sent Events for structured streaming/reconnect.
- Static HTML, CSS, and browser JavaScript as an installable PWA; no frontend framework or build dependency in v1.
- Cloudflare Named Tunnel, Access, DNS, and WAF. No Worker, Durable Object, D1, or R2 in v1.
- Node `crypto` plus Cloudflare Access JWKS for origin-side JWT verification.

The dependency-minimal stack is intentional: this service is equivalent to a remote development shell, so each runtime dependency increases supply-chain exposure.

## Commands

```powershell
Copy-Item .env.example .env
$env:CODERELAY_WORKSPACE = (Get-Location).Path
npm test
npm run check
npm run dev
```

Production-style local start:

```powershell
npm start
```

## Project Structure

```text
src/server/             Gateway, Codex adapter, auth, uploads, preview proxy
src/web/                Static mobile PWA
test/                   Unit and localhost integration tests
scripts/                Cross-platform verification helpers
infra/cloudflare/       Tunnel examples and deployment helpers
docs/                   Spec, threat model, deployment guide, ADRs
.ai/                    Sanitized project memory and conversation log
```

## API Contract

All JSON errors use:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable summary",
    "details": null
  }
}
```

Primary endpoints:

- `GET /health` - loopback/tunnel health without sensitive state.
- `GET /api/bootstrap` - safe workspace and preview configuration.
- `GET /api/events` - authenticated SSE stream with `Last-Event-ID` replay.
- `POST /api/rpc` - allowlisted Codex client request; returns its JSON-RPC result.
- `POST /api/rpc/respond` - response to a pending app-server request/approval.
- `POST /api/uploads` - validated base64 image upload inside the workspace-local upload directory.
- `GET /api/files?q=` - bounded workspace file search for `mention` inputs.
- preview hosts such as `p5173.example.com` - reverse proxy to an allowlisted `127.0.0.1` port, including WebSocket upgrades.

## Code Style

Use small ESM modules, explicit validation at external boundaries, and error codes that remain stable:

```js
export function assertAllowedMethod(method) {
  if (!ALLOWED_RPC_METHODS.has(method)) {
    throw new PublicError(403, "METHOD_NOT_ALLOWED", "RPC method is not exposed");
  }
}
```

- `camelCase` variables/functions; `PascalCase` classes; `UPPER_SNAKE_CASE` constants.
- Never interpolate user input into a shell command.
- Browser rendering uses DOM `textContent`; no user-controlled `innerHTML`.
- External protocol objects are treated as untrusted until validated.

## Testing Strategy

- Unit tests: configuration, RPC policy, path containment, uploads, JWT claims, SSE replay, preview host parsing.
- Integration tests: fake JSONL app-server process, HTTP API, SSE notifications, approval round trips.
- Live smoke test: real `codex app-server` initialize and `thread/list` without creating a billable turn.
- Browser smoke test: mobile viewport, reconnect state, file picker, approval card, and zero console errors when browser tooling is available.

Every behavioral implementation begins with a failing `node:test` test.

## Security Boundaries

### Always

- Bind the origin to loopback only.
- Require Cloudflare Access at the edge and verify the Access JWT again at the Gateway.
- Restrict Codex to the configured workspace, `workspace-write`, and `on-request` approval.
- Validate request size, JSON shape, filenames, MIME type, magic bytes, paths, hostnames, ports, and JWT claims.
- Keep an in-memory audit trail of security-relevant actions without secrets or full prompt content.

### Ask First

- Add another identity provider, workspace, external service, upload type, or preview port.
- Enable network or filesystem permissions outside the configured workspace.
- Install Claude Code or add a Claude adapter.

### Never

- Expose Codex `app-server` directly to a public/shared network.
- Allow remote clients to select `danger-full-access`, `never` approval, config writes, account login, plugins, arbitrary process APIs, or official Remote methods.
- Log API keys, Access JWTs, cookies, auth files, prompt bodies, or `.env` contents.
- Proxy a user-supplied hostname/IP or any non-loopback preview target.

## Success Criteria

1. The real local Codex app-server completes `initialize` and `thread/list` through the adapter while preserving the custom provider configuration.
2. A mobile browser can create/resume a thread and see structured streaming updates after reconnecting.
3. File mentions, image inputs, safe links, plans, diffs, output, and supported approvals have dedicated UI states.
4. Unsafe RPC methods and permission overrides are rejected by automated tests.
5. Only configured preview ports can be reached through preview hostnames, and HMR WebSocket upgrades are proxied.
6. Production mode fails closed when Cloudflare Access verification is not configured.
7. `npm test` and `npm run check` pass with no external network dependency.

## Open Questions

- Final control and preview domain names.
- Cloudflare Access identity provider and allowed email/workspace policy.
- Which extra local development ports should be allowlisted.
- Whether the later Claude Code adapter should use the Agent SDK, CLI stream JSON, or ACP after Claude Code is installed and its exact local capabilities are verified.
