# CodeRelay Project Memory

- Goal: a single-user mobile PWA that remotely controls local Codex/Claude Code-style agents and exposes allowlisted local development previews through Cloudflare.
- Host: Windows PC, intended to stay online.
- Current Codex uses a custom third-party Responses-compatible provider. Sensitive endpoint and credentials must never be logged or committed.
- Official ChatGPT Remote is not the primary path: the host currently reports no official Codex/ChatGPT login, while Remote requires the same ChatGPT account and workspace on host and phone.
- Verified on 2026-07-22: Codex app-server JSONL stdio successfully answered `initialize` and `thread/list` under the existing custom provider configuration.
- Architecture: loopback Node Gateway; Codex app-server stdio; REST + SSE; static mobile PWA; Cloudflare Named Tunnel + Access; origin-side Access JWT verification; allowlisted loopback preview ports.
- Safety defaults: one workspace, `workspace-write`, `on-request`, no remotely enabled yolo/danger-full-access, no public app-server transport.
- Implemented mobile PWA parity for the MVP: thread list/create/resume/read/search, prompt/steer/interrupt, fuzzy file mentions, image upload, plan/command/diff/link rendering, structured approvals, SSE reconnect, and preview links.
- Production entry point starts the real local Codex app-server before the loopback HTTP Gateway and shuts both down together.
- Cloudflare Access verification accepts a bounded comma-separated AUD list so the control application and exact per-port preview applications remain separate.
- Production Cloudflare deployment uses `coderelay.geiwoaichide.cc.cd` plus explicit first-level preview hosts for ports 3000, 4173, 5173, 8000, and 8788. Deeper preview hostnames were rejected because full-zone Universal SSL covers only first-level subdomains.
- The Windows `CodeRelay Cloudflare` scheduled task runs `scripts/start-cloudflare.ps1` at logon. The script discovers Access/Tunnel configuration at runtime and never stores a Tunnel token in task arguments.
- Real Codex fuzzy file search returns an absolute root plus a relative path; CodeRelay normalizes this to a canonical workspace path and rejects symlink/junction escapes before a mention or image reaches Codex.
- Public HTTPS, DNS, Access redirects, Tunnel health, local origin health, and scheduled-task recovery are verified. The authenticated PWA flow still requires the user to complete the first email OTP login in a browser.
- The single canonical startup task is `CodeRelay Cloudflare`, invoking `scripts/start-cloudflare.ps1` at logon and every five minutes; duplicate task state was removed. The script clears `CLOUDFLARE_API_TOKEN` before spawning child processes.
- Production Host routing requires an exact `CODERELAY_CONTROL_HOST`. Preview routing accepts only strict `p<digits>.<CODERELAY_PREVIEW_SUFFIX>` hostnames, and unrelated sibling hosts fail closed with `HOST_NOT_ALLOWED`. This prevents the control hostname from being mistaken for a preview when the preview suffix is the zone apex.
