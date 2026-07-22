# ADR-0002: Use explicit first-level preview hostnames

## Status

Accepted

## Date

2026-07-22

## Context

CodeRelay maps allowlisted loopback development ports to authenticated Cloudflare hostnames. The original deployment example used names such as `p5173.preview.example.com` behind a wildcard DNS record and wildcard Access application.

For a full-setup zone using Cloudflare Universal SSL, certificates cover the zone apex and first-level subdomains only. Deeper names such as `p5173.preview.example.com` do not receive a valid edge certificate without Advanced Certificate Manager or a custom certificate.

Source: https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/

## Decision

Use one explicit first-level hostname per allowlisted port:

- `p3000.example.com`
- `p4173.example.com`
- `p5173.example.com`
- `p8000.example.com`
- `p8788.example.com`

Create an exact proxied DNS record and exact Cloudflare Access application for each hostname. Set `CODERELAY_CONTROL_HOST` to the exact control hostname, set `CODERELAY_PREVIEW_SUFFIX` to the zone name, and configure every Access application AUD in `CF_ACCESS_AUDIENCE`. The Gateway routes only the exact control hostname or a strict `p<digits>.<suffix>` preview hostname; unrelated sibling subdomains fail closed.

## Alternatives considered

### Deeper wildcard preview domain

Rejected as the default because Universal SSL does not cover it in a full-setup zone.

### First-level wildcard DNS and Access application

Rejected because it would route and protect unrelated first-level subdomains through CodeRelay.

### Advanced Certificate Manager

Valid when deeper preview names are required, but rejected as the default because the explicit first-level design works without an additional paid certificate product.

## Consequences

- Preview URLs have the form `p<port>.example.com`.
- Adding a preview port requires a DNS record, Access application/policy, Tunnel ingress rule, and AUD entry.
- Unpublished ports do not resolve publicly, while the Gateway still enforces its own port allowlist.
- The control hostname cannot be confused with a preview hostname when the preview suffix is the zone apex.
- The deployment remains compatible with Universal SSL and does not capture unrelated subdomains.
