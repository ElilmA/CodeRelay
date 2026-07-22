# ADR-0001: Use a structured local Gateway over Codex app-server stdio

## Status

Accepted

## Date

2026-07-22

## Context

The phone experience needs more than a remote terminal. It must preserve file references, image inputs, links, plans, approvals, diffs, command output, interruption, and thread resume semantics. The host uses a custom Codex model provider through a third-party API relay and is not signed in to an official ChatGPT account, so official Remote is not available as the primary path.

The public entry point is security-sensitive because Codex can modify code and run commands on the host.

## Decision

- Spawn `codex app-server --listen stdio://` locally and bridge its JSONL protocol through a narrow REST + SSE contract.
- Keep the model transport untouched so app-server inherits the existing `model_provider="custom"` configuration.
- Use a server-side RPC allowlist and forcibly apply `workspace-write` plus `on-request` for remotely created/resumed threads.
- Bind CodeRelay to `127.0.0.1`; use Cloudflare Named Tunnel for connectivity and Cloudflare Access plus origin JWT verification for identity.
- Serve a static installable PWA from the same process.
- Route preview subdomains only to explicitly allowlisted `127.0.0.1` ports.

## Alternatives Considered

### Official ChatGPT Remote only

Best native parity, but it requires the same official ChatGPT account/workspace on host and phone. The current host reports no official Codex login, so it is unavailable. It remains an optional fallback if the user later signs in officially.

### PTY/xterm bridge

Easy to prototype, but terminal escape sequences lose stable structured semantics for plans, approvals, file changes, images, and reconnect state.

### Public app-server WebSocket

The protocol can listen on WebSocket, but exposing it directly expands the remote-shell attack surface. The official manual also warns against exposing app-server transports on public/shared networks.

### Cloudflare Worker or Durable Object relay

Adds a second stateful layer without helping access the local filesystem or toolchain. Named Tunnel already transports HTTP streaming and WebSocket preview traffic to the loopback origin.

### React/Next.js application

Useful at larger scale, but unnecessary for the first single-user surface. A static PWA avoids a frontend dependency tree and keeps auditing straightforward.

## Consequences

- CodeRelay must track the experimental app-server protocol and pin/test against the installed Codex version.
- SSE is used for agent events while REST handles commands and approvals; this is simpler to reconnect on mobile than a custom bidirectional socket.
- Some desktop-only or account/cloud features are intentionally not exposed.
- A later Claude adapter can implement the same internal event contract without changing Cloudflare ingress or the mobile shell.

