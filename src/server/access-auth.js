import { createPublicKey, verify } from "node:crypto";

import { PublicError } from "./errors.js";

export function isLoopbackAddress(address) {
  if (typeof address !== "string") return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function decodeJson(segment, label) {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new PublicError(401, "ACCESS_TOKEN_INVALID", `Cloudflare Access token ${label} is invalid`);
  }
}

function parseJwt(token) {
  if (typeof token !== "string" || token.length === 0 || token.length > 16_384) {
    throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access token is invalid");
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access token is invalid");
  }
  return {
    header: decodeJson(parts[0], "header"),
    payload: decodeJson(parts[1], "payload"),
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], "base64url"),
  };
}

function validateClaims(payload, { issuer, audiences, allowedEmail, now = Math.floor(Date.now() / 1000) }) {
  const tokenAudiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const email = typeof payload.email === "string" ? payload.email.toLowerCase() : "";
  const valid =
    payload.iss === issuer &&
    audiences.some((audience) => tokenAudiences.includes(audience)) &&
    Number.isFinite(payload.exp) &&
    payload.exp > now &&
    (payload.nbf === undefined || (Number.isFinite(payload.nbf) && payload.nbf <= now + 30)) &&
    email === allowedEmail &&
    typeof payload.sub === "string" &&
    payload.sub.length > 0;

  if (!valid) {
    throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access token claims are invalid");
  }
  return { email, subject: payload.sub };
}

export class AccessJwtVerifier {
  constructor({ issuer, audience, audiences, allowedEmail, fetchImpl = fetch, cacheTtlMs = 5 * 60 * 1000 }) {
    this.issuer = issuer.replace(/\/$/, "");
    this.audiences = [...new Set(
      (Array.isArray(audiences) ? audiences : [audience]).filter((value) => typeof value === "string" && value.length > 0),
    )];
    this.allowedEmail = allowedEmail.toLowerCase();
    this.fetchImpl = fetchImpl;
    this.cacheTtlMs = cacheTtlMs;
    this.jwks = null;
    this.jwksExpiresAt = 0;
  }

  async verify(token) {
    const parsed = parseJwt(token);
    if (parsed.header.alg !== "RS256" || typeof parsed.header.kid !== "string") {
      throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access token algorithm is invalid");
    }

    let jwk = await this.#findKey(parsed.header.kid, false);
    if (!jwk) jwk = await this.#findKey(parsed.header.kid, true);
    if (!jwk) throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access signing key was not found");

    let publicKey;
    try {
      publicKey = createPublicKey({ key: jwk, format: "jwk" });
    } catch {
      throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access signing key is invalid");
    }

    const signatureValid = verify(
      "RSA-SHA256",
      Buffer.from(parsed.signingInput),
      publicKey,
      parsed.signature,
    );
    if (!signatureValid) {
      throw new PublicError(401, "ACCESS_TOKEN_INVALID", "Cloudflare Access token signature is invalid");
    }

    return validateClaims(parsed.payload, {
      issuer: this.issuer,
      audiences: this.audiences,
      allowedEmail: this.allowedEmail,
    });
  }

  async #findKey(kid, forceRefresh) {
    if (forceRefresh || !this.jwks || Date.now() >= this.jwksExpiresAt) await this.#refreshKeys();
    return this.jwks.find((key) => key.kid === kid && (!key.alg || key.alg === "RS256"));
  }

  async #refreshKeys() {
    let response;
    try {
      response = await this.fetchImpl(`${this.issuer}/cdn-cgi/access/certs`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new PublicError(503, "ACCESS_KEYS_UNAVAILABLE", "Cloudflare Access signing keys are unavailable");
    }
    if (!response.ok) {
      throw new PublicError(503, "ACCESS_KEYS_UNAVAILABLE", "Cloudflare Access signing keys are unavailable");
    }
    const body = await response.json();
    if (!Array.isArray(body?.keys)) {
      throw new PublicError(503, "ACCESS_KEYS_UNAVAILABLE", "Cloudflare Access signing keys response is invalid");
    }
    this.jwks = body.keys;
    this.jwksExpiresAt = Date.now() + this.cacheTtlMs;
  }
}

export async function authenticateRequest(request, config, verifier) {
  if (config.devAuthBypass && isLoopbackAddress(request.socket?.remoteAddress)) {
    return { email: "local-development", subject: "loopback" };
  }

  const token = request.headers?.["cf-access-jwt-assertion"];
  if (typeof token !== "string" || token.length === 0) {
    throw new PublicError(401, "ACCESS_TOKEN_REQUIRED", "Cloudflare Access authentication is required");
  }
  return verifier.verify(token);
}
