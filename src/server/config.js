import fs from "node:fs";
import path from "node:path";

import { PublicError } from "./errors.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

function integer(value, fallback, { min, max }) {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function boolean(value, fallback = false) {
  if (value === undefined) return fallback;
  return String(value).toLowerCase() === "true";
}

function previewPorts(value) {
  const ports = new Set();
  for (const item of String(value ?? "").split(",")) {
    const port = Number.parseInt(item.trim(), 10);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) ports.add(port);
  }
  return ports;
}

function dnsName(value, variable) {
  const name = String(value ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!name) return null;
  if (name.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
    throw new PublicError(500, "CONFIG_ERROR", `${variable} must be a valid DNS hostname`);
  }
  return name;
}

function previewSuffix(value) {
  return dnsName(String(value ?? "").trim().replace(/^\*\./, ""), "CODERELAY_PREVIEW_SUFFIX");
}

function accessAudiences(value) {
  return [...new Set(
    String(value ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 512),
  )].slice(0, 10);
}

function accessIssuer(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new PublicError(500, "CONFIG_ERROR", "CF_ACCESS_ISSUER must be a valid HTTPS URL");
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".cloudflareaccess.com")) {
    throw new PublicError(500, "CONFIG_ERROR", "CF_ACCESS_ISSUER must use the Cloudflare Access HTTPS team domain");
  }
  return url.origin;
}

export function loadConfig(env = process.env) {
  const host = env.CODERELAY_HOST || "127.0.0.1";
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new PublicError(500, "HOST_NOT_LOOPBACK", "CodeRelay must listen on a loopback host");
  }

  const workspace = path.resolve(env.CODERELAY_WORKSPACE || process.cwd());
  let workspaceStats;
  try {
    workspaceStats = fs.statSync(workspace);
  } catch {
    throw new PublicError(500, "CONFIG_ERROR", "CODERELAY_WORKSPACE must exist");
  }
  if (!workspaceStats.isDirectory()) {
    throw new PublicError(500, "CONFIG_ERROR", "CODERELAY_WORKSPACE must be a directory");
  }

  const devAuthBypass = boolean(env.CODERELAY_DEV_AUTH_BYPASS);
  const controlHost = dnsName(env.CODERELAY_CONTROL_HOST, "CODERELAY_CONTROL_HOST");
  if (!devAuthBypass && !controlHost) {
    throw new PublicError(500, "CONTROL_HOST_REQUIRED", "CODERELAY_CONTROL_HOST is required outside development bypass");
  }
  const issuer = accessIssuer(env.CF_ACCESS_ISSUER?.trim());
  const audiences = accessAudiences(env.CF_ACCESS_AUDIENCE);
  const audience = audiences[0] ?? null;
  const allowedEmail = env.CF_ACCESS_ALLOWED_EMAIL?.trim().toLowerCase() || null;
  if (!devAuthBypass && (!issuer || !audience || !allowedEmail)) {
    throw new PublicError(
      500,
      "ACCESS_CONFIG_REQUIRED",
      "Cloudflare Access issuer, audience, and allowed email are required",
    );
  }

  return {
    host,
    port: integer(env.CODERELAY_PORT, 8787, { min: 1, max: 65535 }),
    workspace,
    webRoot: path.resolve("src/web"),
    uploadDirectory: path.join(workspace, ".coderelay", "uploads"),
    maxUploadBytes: integer(env.CODERELAY_MAX_UPLOAD_BYTES, 8 * 1024 * 1024, {
      min: 1024,
      max: 20 * 1024 * 1024,
    }),
    devAuthBypass,
    controlHost,
    access: { issuer, audience, audiences, allowedEmail },
    previewSuffix: previewSuffix(env.CODERELAY_PREVIEW_SUFFIX),
    previewPorts: previewPorts(env.CODERELAY_PREVIEW_PORTS),
  };
}
