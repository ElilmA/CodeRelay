# Cloudflare Deployment

CodeRelay uses Cloudflare as the authenticated public edge. Codex and all source files remain on the Windows host.

## 1. Choose hostnames

Reserve one control hostname and one first-level hostname per allowed preview port:

```text
coderelay.example.com
p5173.example.com
p3000.example.com
```

The preview name is strict: `p` followed by an allowlisted port, then the configured suffix. Requests never choose an IP or arbitrary upstream hostname.

For a normal full-setup zone using Universal SSL, do not use a deeper hostname such as `p5173.preview.example.com`: Universal SSL covers only the zone apex and first-level subdomains. Deeper hostnames require Advanced Certificate Manager or a custom certificate. See [Cloudflare's Universal SSL limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/).

## 2. Create a Named Tunnel

Install `cloudflared`, authenticate the zone, and create a locally managed tunnel:

```powershell
cloudflared tunnel login
cloudflared tunnel create coderelay
```

Copy [config.example.yml](../infra/cloudflare/config.example.yml), replace the tunnel UUID, Windows username, and domains, then validate it:

```powershell
cloudflared tunnel ingress validate
cloudflared tunnel run coderelay
```

Create proxied DNS routes for the control hostname and each explicitly allowed preview port:

```powershell
cloudflared tunnel route dns coderelay coderelay.example.com
cloudflared tunnel route dns coderelay p3000.example.com
cloudflared tunnel route dns coderelay p4173.example.com
cloudflared tunnel route dns coderelay p5173.example.com
cloudflared tunnel route dns coderelay p8000.example.com
cloudflared tunnel route dns coderelay p8788.example.com
```

The explicit records avoid routing unrelated subdomains into a development proxy and are covered by Universal SSL. Each record targets the Tunnel's `UUID.cfargotunnel.com` hostname.

## 3. Protect both surfaces with Access

Create self-hosted Access applications for:

- `coderelay.example.com`
- every enabled preview hostname, such as `p3000.example.com` and `p5173.example.com`

Use an Allow policy restricted to your identity. Prefer an identity provider with MFA and keep the session duration conservative, such as 8 hours. Do not add a Bypass policy for either application.

Each Access application has an Application Audience (`AUD`) value. Configure the control AUD and every preview AUD, comma-separated:

```dotenv
CF_ACCESS_ISSUER=https://your-team.cloudflareaccess.com
CF_ACCESS_AUDIENCE=control-aud,p3000-aud,p4173-aud,p5173-aud,p8000-aud,p8788-aud
CF_ACCESS_ALLOWED_EMAIL=you@example.com
```

The Gateway accepts only a valid RS256 token issued by that team domain, matching one configured AUD and the exact allowed email. It also removes the Access JWT and Cloudflare authorization cookie before proxying a preview request to the local dev server.

## 4. Configure CodeRelay

Copy `.env.example` to `.env`, but load it through your preferred Windows process manager or PowerShell environment. Node does not automatically read `.env` in this project.

```powershell
$env:CODERELAY_WORKSPACE = "D:\path\to\your\project"
$env:CODERELAY_HOST = "127.0.0.1"
$env:CODERELAY_PORT = "8787"
$env:CODERELAY_DEV_AUTH_BYPASS = "false"
$env:CF_ACCESS_ISSUER = "https://your-team.cloudflareaccess.com"
$env:CF_ACCESS_AUDIENCE = "control-aud,p3000-aud,p4173-aud,p5173-aud,p8000-aud,p8788-aud"
$env:CF_ACCESS_ALLOWED_EMAIL = "you@example.com"
$env:CODERELAY_CONTROL_HOST = "coderelay.example.com"
$env:CODERELAY_PREVIEW_SUFFIX = "example.com"
$env:CODERELAY_PREVIEW_PORTS = "3000,4173,5173,8000,8788"
npm start
```

CodeRelay refuses a non-loopback listener and fails closed when production Access settings or the exact control hostname are missing. Only that control hostname and strict `p<port>.<preview-suffix>` preview names are accepted; unrelated hostnames return 403.

For local-only development, set `CODERELAY_DEV_AUTH_BYPASS=true`. That bypass works only when the TCP peer is loopback and must never be used as the tunnel deployment configuration.

## 5. Start local previews

Run development servers on an allowlisted port. They may listen on `127.0.0.1`; they do not need a public listener.

```powershell
npm run dev -- --host 127.0.0.1 --port 5173
```

Open `https://p5173.example.com`. CodeRelay rewrites the upstream Host header to `127.0.0.1:5173` and proxies HTTP plus WebSocket upgrades, which supports common HMR clients.

Changing `CODERELAY_PREVIEW_PORTS` requires restarting CodeRelay. Do not allowlist database consoles, Docker APIs, admin panels, or services that were not intended for browser access.

## 6. Edge hardening

Recommended Cloudflare controls:

- Require Access on control and preview applications.
- Enable managed WAF rules for the zone.
- Add conservative rate limits for `/api/rpc`, `/api/rpc/respond`, and `/api/uploads`.
- Keep Bot Fight Mode/challenges away from authenticated SSE traffic if they cause reconnect loops; Access remains mandatory.
- Review Access logs for unfamiliar identities or locations.
- Remove preview DNS/tunnel routes when they are no longer needed.

## 7. Windows persistence

Run CodeRelay and `cloudflared tunnel run coderelay` under a Windows service wrapper or Task Scheduler with automatic restart. [start-cloudflare.ps1](../scripts/start-cloudflare.ps1) can discover Cloudflare resource IDs and retrieve the Tunnel token at runtime from a user-level API token, keeping the Tunnel credential out of task arguments. Use a dedicated local account where practical.

Do not embed API keys, Access tokens, tunnel credentials, or `.env` contents in task arguments that are visible to other users. Keep the tunnel credential file ACL restricted.

## 8. Verification

1. `http://127.0.0.1:8787/health` returns `{"ok":true,"service":"coderelay"}` on the host.
2. An unauthenticated visit to the public hostname is redirected to Access.
3. After login, the PWA loads and shows `workspace-write` / `on-request`.
4. `p<allowed-port>.<preview-suffix>` loads. Unpublished ports should have no DNS record; if an unlisted hostname is routed manually, the Gateway returns 403.
5. Closing the phone screen and returning reconnects SSE and replays buffered events.
6. A command or file-change request appears as an approval card and cannot grant session-wide approval.

## Official Remote compatibility

The local Codex installation currently uses a custom third-party Responses-compatible provider and is not signed in to an official ChatGPT workspace. Official Codex Remote therefore is not available in this configuration. CodeRelay does not depend on official Remote: `codex app-server` inherits the existing local provider configuration, which has been verified with `initialize` and `thread/list`.
