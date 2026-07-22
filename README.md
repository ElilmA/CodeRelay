# CodeRelay

CodeRelay is a single-user, mobile-first PWA for controlling a local Codex app-server through Cloudflare Access and Tunnel. It also exposes explicitly allowlisted local development ports through authenticated preview hostnames.

The model still runs through the Codex configuration already present on the computer. A custom third-party Responses-compatible provider works with this self-hosted path; official ChatGPT/Codex Remote remains separate and requires an official account/workspace login.

## Included

- list, create, resume, search, and read Codex threads;
- send prompts, steer active turns, and interrupt work;
- fuzzy workspace file mentions and PNG/JPEG/WebP inputs;
- structured mobile cards for plans, commands, diffs, reasoning, links, and turn state;
- command, file-change, user-input, and MCP elicitation approvals;
- SSE reconnect/replay and installable PWA shell;
- authenticated HTTP/WebSocket preview proxy for allowlisted loopback ports;
- Cloudflare Access JWT signature, issuer, audience, expiry, and email verification at the origin.

## Quick start

Requirements: Node.js 22.12+, a working `codex` CLI, and a Windows host that remains online.

```powershell
npm test
npm run check

$env:CODERELAY_WORKSPACE = (Get-Location).Path
$env:CODERELAY_DEV_AUTH_BYPASS = "true"
$env:CODERELAY_PREVIEW_SUFFIX = "example.com"
$env:CODERELAY_PREVIEW_PORTS = "3000,5173"
npm start
```

Open `http://127.0.0.1:8787`. The development auth bypass is loopback-only. Use the production Cloudflare settings before exposing the tunnel.

## Commands

| Command | Purpose |
| --- | --- |
| `npm start` | Start Codex app-server and the CodeRelay Gateway |
| `npm run dev` | Start with Node watch mode |
| `npm test` | Run unit and localhost integration tests |
| `npm run check` | Check JavaScript syntax, PWA assets, JSON, and unsafe DOM patterns |

## Architecture

```text
Phone PWA
  -> Cloudflare Access
  -> Cloudflare Named Tunnel
  -> 127.0.0.1 CodeRelay Gateway
       -> JSONL stdio -> codex app-server -> configured model provider
       -> HTTP/WS -> allowlisted 127.0.0.1 development ports
```

The experimental Codex WebSocket listener is never exposed. All remote RPC methods pass through a server-side allowlist that fixes the workspace, sandbox (`workspace-write`), and approval policy (`on-request`).

See [the specification](docs/spec.md), [threat model](docs/threat-model.md), [architecture decision](docs/decisions/0001-structured-local-gateway.md), and [Cloudflare deployment guide](docs/cloudflare-deployment.md).

## Configuration

Copy values from `.env.example` into the environment used to launch Node. This project deliberately has no dotenv dependency and does not load `.env` automatically.

`CF_ACCESS_AUDIENCE` accepts up to ten comma-separated values. A production deployment normally uses one AUD for the control hostname and one for each explicitly published preview port.

`CODERELAY_CONTROL_HOST` is required in production and must exactly match the control application hostname. Preview routing only accepts the strict `p<port>.<suffix>` shape; other hostnames fail closed.

On Windows, [scripts/start-cloudflare.ps1](scripts/start-cloudflare.ps1) can discover the deployed Tunnel, Access applications, AUD values, and owner policy at runtime. It does not store a Tunnel token in the script or task arguments.

Never commit real API keys, tunnel credentials, Access tokens, cookies, or `.env` files.

## Current limits

- One CodeRelay instance controls one workspace.
- The mobile UI is a structured Codex control surface, not a pixel-identical copy of the desktop Codex application.
- Large diffs and terminal output are readable on mobile but remain more comfortable on desktop.
- State is sourced from Codex threads and an in-memory SSE replay buffer; CodeRelay does not add its own transcript database.
- Claude Code is not installed on this host, so its adapter is intentionally deferred.
- Preview services are development servers. Access protects them, but they may still expose debug details to the authenticated user.
