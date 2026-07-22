import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";

import { AccessJwtVerifier, authenticateRequest, isLoopbackAddress } from "../src/server/access-auth.js";
import { loadConfig } from "../src/server/config.js";
import { PublicError } from "../src/server/errors.js";

const workspace = process.cwd();

function baseEnv(overrides = {}) {
  return {
    CODERELAY_HOST: "127.0.0.1",
    CODERELAY_PORT: "8787",
    CODERELAY_WORKSPACE: workspace,
    CF_ACCESS_ISSUER: "https://team.cloudflareaccess.com",
    CF_ACCESS_AUDIENCE: "audience-1",
    CF_ACCESS_ALLOWED_EMAIL: "owner@example.com",
    CODERELAY_DEV_AUTH_BYPASS: "false",
    CODERELAY_CONTROL_HOST: "coderelay.example.com",
    CODERELAY_PREVIEW_SUFFIX: "preview.example.com",
    CODERELAY_PREVIEW_PORTS: "3000,5173,5173,65536,bad",
    CODERELAY_MAX_UPLOAD_BYTES: "8388608",
    ...overrides,
  };
}

test("configuration binds to loopback and normalizes preview settings", () => {
  const config = loadConfig(baseEnv());
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 8787);
  assert.equal(config.controlHost, "coderelay.example.com");
  assert.deepEqual([...config.previewPorts], [3000, 5173]);
  assert.equal(config.previewSuffix, "preview.example.com");
});

test("production-style config requires an explicit control hostname", () => {
  assert.throws(
    () => loadConfig(baseEnv({ CODERELAY_CONTROL_HOST: "" })),
    (error) => error instanceof PublicError && error.code === "CONTROL_HOST_REQUIRED",
  );
});

test("configuration rejects a control URL instead of an exact DNS hostname", () => {
  assert.throws(
    () => loadConfig(baseEnv({ CODERELAY_CONTROL_HOST: "https://coderelay.example.com" })),
    (error) => error instanceof PublicError && error.code === "CONFIG_ERROR",
  );
});

test("configuration accepts separate Access audiences for control and preview applications", () => {
  const config = loadConfig(baseEnv({ CF_ACCESS_AUDIENCE: "control-aud, preview-aud,control-aud" }));
  assert.deepEqual(config.access.audiences, ["control-aud", "preview-aud"]);
});

test("configuration rejects public origin listeners", () => {
  assert.throws(
    () => loadConfig(baseEnv({ CODERELAY_HOST: "0.0.0.0" })),
    (error) => error instanceof PublicError && error.code === "HOST_NOT_LOOPBACK",
  );
});

test("production-style config fails closed without Cloudflare Access settings", () => {
  assert.throws(
    () =>
      loadConfig(
        baseEnv({
          CF_ACCESS_ISSUER: "",
          CF_ACCESS_AUDIENCE: "",
          CF_ACCESS_ALLOWED_EMAIL: "",
        }),
      ),
    (error) => error instanceof PublicError && error.code === "ACCESS_CONFIG_REQUIRED",
  );
});

test("explicit development bypass may omit Access config but remains marked", () => {
  const config = loadConfig(
    baseEnv({
      CODERELAY_DEV_AUTH_BYPASS: "true",
      CF_ACCESS_ISSUER: "",
      CF_ACCESS_AUDIENCE: "",
      CF_ACCESS_ALLOWED_EMAIL: "",
    }),
  );
  assert.equal(config.devAuthBypass, true);
});

test("recognizes loopback socket address forms", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.1.10"), false);
});

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function createToken(privateKey, header, payload) {
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

test("verifies Cloudflare Access JWT signature and claims", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "key-1";
  jwk.alg = "RS256";
  const now = Math.floor(Date.now() / 1000);
  const token = createToken(
    privateKey,
    { alg: "RS256", kid: "key-1", typ: "JWT" },
    {
      iss: "https://team.cloudflareaccess.com",
      aud: ["audience-1"],
      email: "owner@example.com",
      sub: "user-1",
      iat: now - 10,
      nbf: now - 10,
      exp: now + 300,
    },
  );
  const verifier = new AccessJwtVerifier({
    issuer: "https://team.cloudflareaccess.com",
    audience: "audience-1",
    allowedEmail: "owner@example.com",
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }),
  });

  const actor = await verifier.verify(token);
  assert.deepEqual(actor, { email: "owner@example.com", subject: "user-1" });
});

test("accepts a token for any explicitly configured Access application audience", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256" };
  const now = Math.floor(Date.now() / 1000);
  const token = createToken(
    privateKey,
    { alg: "RS256", kid: "key-1" },
    {
      iss: "https://team.cloudflareaccess.com",
      aud: ["preview-aud"],
      email: "owner@example.com",
      sub: "user-1",
      exp: now + 300,
    },
  );
  const verifier = new AccessJwtVerifier({
    issuer: "https://team.cloudflareaccess.com",
    audiences: ["control-aud", "preview-aud"],
    allowedEmail: "owner@example.com",
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }),
  });

  assert.deepEqual(await verifier.verify(token), { email: "owner@example.com", subject: "user-1" });
});

test("rejects expired or wrong-audience Access tokens", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256" };
  const now = Math.floor(Date.now() / 1000);
  const token = createToken(
    privateKey,
    { alg: "RS256", kid: "key-1" },
    {
      iss: "https://team.cloudflareaccess.com",
      aud: "wrong-audience",
      email: "owner@example.com",
      sub: "user-1",
      exp: now - 1,
    },
  );
  const verifier = new AccessJwtVerifier({
    issuer: "https://team.cloudflareaccess.com",
    audience: "audience-1",
    allowedEmail: "owner@example.com",
    fetchImpl: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }),
  });

  await assert.rejects(
    () => verifier.verify(token),
    (error) => error instanceof PublicError && error.code === "ACCESS_TOKEN_INVALID",
  );
});

test("development bypass authenticates loopback only", async () => {
  const verifier = { verify: async () => assert.fail("JWT verifier should not run") };
  const config = { devAuthBypass: true };
  const localRequest = { socket: { remoteAddress: "::ffff:127.0.0.1" }, headers: {} };
  assert.deepEqual(await authenticateRequest(localRequest, config, verifier), {
    email: "local-development",
    subject: "loopback",
  });

  const remoteRequest = { socket: { remoteAddress: "10.0.0.5" }, headers: {} };
  await assert.rejects(
    () => authenticateRequest(remoteRequest, config, verifier),
    (error) => error instanceof PublicError && error.code === "ACCESS_TOKEN_REQUIRED",
  );
});
