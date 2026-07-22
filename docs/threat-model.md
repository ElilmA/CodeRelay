# CodeRelay Threat Model

## Assets

- Workspace source code and Git history.
- Local shell/toolchain execution.
- Codex and other developer credentials available to the host process.
- Conversation transcripts, diffs, screenshots, and uploaded images.
- Loopback development services that may expose debug information.

## Trust Boundaries

1. Phone/browser to Cloudflare Access.
2. Cloudflare Tunnel to the loopback Gateway.
3. Gateway HTTP input to Codex app-server JSONL.
4. Codex/model/tool output back to the browser DOM.
5. Preview hostname to a loopback development port.
6. Uploaded browser files to the workspace filesystem.

## Primary Abuse Cases and Controls

| Threat | Abuse case | Control |
| --- | --- | --- |
| Spoofing | Attacker reaches the tunnel URL | Access policy, MFA-capable IdP, Gateway JWT signature/audience/issuer/email verification |
| Tampering | Client sends hidden dangerous Codex settings | RPC allowlist and server-side override/removal of sandbox, approval, cwd, config, provider, and permission fields |
| Repudiation | Remote destructive approval is denied later | Timestamped security audit events with actor email, method, thread/item IDs, and decision; no secrets/prompt bodies |
| Information disclosure | Stack traces, tokens, or arbitrary files leak | Generic public errors, log redaction, workspace containment, safe bootstrap response, no auth/config/file APIs |
| Denial of service | Huge JSON/image/event streams exhaust memory | Request/upload caps, SSE ring buffer cap, bounded file search, timeouts, one app-server child, Cloudflare rate limits |
| Elevation of privilege | Remote user enables yolo, outside-workspace writes, or arbitrary processes | Fixed `workspace-write` + `on-request`, deny dangerous methods, validate approval responses, no remote config/process/account APIs |
| SSRF | Preview route targets metadata/private network | Parse port from a strict hostname shape; target only `127.0.0.1`; require static port allowlist; no redirects/fetch-by-URL API |
| Path traversal | Upload or file reference escapes workspace | Resolve canonical absolute paths and require containment under the configured root |
| XSS | Agent output or filename becomes executable HTML | Render with `textContent`, create link elements only for parsed `http:`/`https:` URLs, strict CSP |

## Residual Risk

An authorized phone session can approve commands that modify or delete workspace files. Access controls reduce who can do this; they cannot make an approved command harmless. Keep backups, use Git, retain `on-request`, and review command/file approval cards carefully.

