import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";

import { authenticateRequest } from "./access-auth.js";
import { sanitizeServerResponse } from "./approvals.js";
import { EventHub } from "./event-hub.js";
import { PublicError, toErrorBody } from "./errors.js";
import { isPathInside } from "./paths.js";
import { sanitizeRpcRequest } from "./policy.js";
import { hostnameFromHeader, isPreviewHost, parsePreviewPort, previewUrls, proxyPreviewHttp, proxyPreviewUpgrade } from "./preview-proxy.js";
import { saveImageUpload } from "./uploads.js";

const SUPPORTED_SERVER_REQUESTS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/tool/requestUserInput",
  "mcpServer/elicitation/request",
]);

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/api.js", ["api.js", "text/javascript; charset=utf-8"]],
  ["/approval-ui.js", ["approval-ui.js", "text/javascript; charset=utf-8"]],
  ["/composer.js", ["composer.js", "text/javascript; charset=utf-8"]],
  ["/model.js", ["model.js", "text/javascript; charset=utf-8"]],
  ["/timeline.js", ["timeline.js", "text/javascript; charset=utf-8"]],
  ["/ui.js", ["ui.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json; charset=utf-8"]],
  ["/sw.js", ["sw.js", "text/javascript; charset=utf-8"]],
  ["/icon.svg", ["icon.svg", "image/svg+xml"]],
]);

function setSecurityHeaders(response) {
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("x-frame-options", "DENY");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader("permissions-policy", "camera=(self), microphone=(), geolocation=()");
  response.setHeader(
    "content-security-policy",
    "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'",
  );
}

function sendJson(response, status, body) {
  setSecurityHeaders(response);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readJson(request, maxBytes) {
  const contentType = request.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new PublicError(415, "CONTENT_TYPE_REQUIRED", "Request body must use application/json");
  }
  const declaredLength = Number.parseInt(request.headers["content-length"] ?? "0", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new PublicError(413, "REQUEST_TOO_LARGE", "Request body exceeds the configured limit");
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new PublicError(413, "REQUEST_TOO_LARGE", "Request body exceeds the configured limit");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PublicError(400, "JSON_INVALID", "Request body is not valid JSON");
  }
}

function assertSameOrigin(request) {
  if (request.headers["sec-fetch-site"] === "cross-site") {
    throw new PublicError(403, "CROSS_SITE_REQUEST_BLOCKED", "Cross-site mutation requests are blocked");
  }
  const origin = request.headers.origin;
  if (typeof origin !== "string") return;
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new PublicError(403, "CROSS_SITE_REQUEST_BLOCKED", "Request origin is invalid");
  }
  if (originUrl.host.toLowerCase() !== String(request.headers.host ?? "").toLowerCase()) {
    throw new PublicError(403, "CROSS_SITE_REQUEST_BLOCKED", "Request origin does not match the CodeRelay host");
  }
}

function audit(actor, action, metadata = {}) {
  console.info(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      type: "security-audit",
      actor: actor.email,
      action,
      ...metadata,
    }),
  );
}

function writeSseEvent(response, event) {
  response.write(`id: ${event.id}\n`);
  response.write(`event: ${event.type}\n`);
  response.write(`data: ${JSON.stringify(event.data)}\n\n`);
}

function normalizeFileSearchResult(result, workspace) {
  const values = Array.isArray(result?.files)
    ? result.files
    : Array.isArray(result?.matches)
      ? result.matches
      : Array.isArray(result?.data)
        ? result.data
        : Array.isArray(result)
          ? result
          : [];
  const files = [];

  for (const item of values.slice(0, 100)) {
    const value = typeof item === "string" ? { path: item } : item;
    if (!value || typeof value.path !== "string" || value.path.length === 0) continue;
    const root = typeof value.root === "string" && isPathInside(workspace, value.root) ? value.root : workspace;
    const candidate = path.isAbsolute(value.path) ? path.resolve(value.path) : path.resolve(root, value.path);
    if (!isPathInside(workspace, candidate)) continue;
    files.push({
      path: candidate,
      name: typeof value.file_name === "string" && value.file_name ? value.file_name : path.basename(candidate),
    });
  }
  return { files };
}

async function serveStatic(response, webRoot, pathname) {
  const staticFile = STATIC_FILES.get(pathname);
  if (!staticFile) return false;
  const [filename, contentType] = staticFile;
  let contents;
  try {
    contents = await fs.readFile(path.join(webRoot, filename));
  } catch (error) {
    if (error.code === "ENOENT") throw new PublicError(404, "NOT_FOUND", "Page not found");
    throw error;
  }
  setSecurityHeaders(response);
  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": pathname === "/sw.js" ? "no-cache" : "no-store",
  });
  response.end(contents);
  return true;
}

export function createCodeRelayServer({ config, codexClient, verifier, eventHub = new EventHub({ capacity: 1000 }) }) {
  const pendingServerRequests = new Map();

  codexClient.on("notification", (message) => eventHub.publish("codex.notification", message));
  codexClient.on("diagnostic", (message) => eventHub.publish("gateway.diagnostic", { message }));
  codexClient.on("close", (error) => eventHub.publish("gateway.status", { status: "disconnected", message: error.message }));
  codexClient.on("request", (message) => {
    if (message.method === "currentTime/read") {
      codexClient.respond(message.id, { currentTimeAt: Math.floor(Date.now() / 1000) });
      return;
    }
    if (!SUPPORTED_SERVER_REQUESTS.has(message.method)) {
      codexClient.respond(message.id, undefined, {
        code: -32601,
        message: "CodeRelay does not expose this server request",
      });
      eventHub.publish("gateway.diagnostic", { message: `Rejected unsupported server request: ${message.method}` });
      return;
    }
    pendingServerRequests.set(message.id, { method: message.method, params: message.params });
    eventHub.publish("codex.request", message);
  });

  const server = http.createServer(async (request, response) => {
    try {
      const hostHeader = request.headers.host;
      const hostname = hostnameFromHeader(hostHeader);
      const url = new URL(request.url, "http://coderelay.local");
      if (isPreviewHost(hostHeader, config.previewSuffix)) {
        await authenticateRequest(request, config, verifier);
        const port = parsePreviewPort(hostHeader, config.previewSuffix, config.previewPorts);
        if (!port) throw new PublicError(403, "PREVIEW_NOT_ALLOWED", "Preview port is not allowlisted");
        proxyPreviewHttp(request, response, port);
        return;
      }

      const isLoopbackHealth = request.method === "GET" && url.pathname === "/health" && LOOPBACK_HOSTNAMES.has(hostname);
      if (config.controlHost && hostname !== config.controlHost && !isLoopbackHealth) {
        throw new PublicError(403, "HOST_NOT_ALLOWED", "Host is not configured for CodeRelay");
      }

      if (request.method === "GET" && url.pathname === "/health") {
        sendJson(response, 200, { ok: true, service: "coderelay" });
        return;
      }

      const actor = await authenticateRequest(request, config, verifier);

      if (request.method === "GET" && url.pathname === "/api/bootstrap") {
        sendJson(response, 200, {
          actor,
          workspace: { name: path.basename(config.workspace), path: config.workspace },
          previews: previewUrls(config.previewSuffix, config.previewPorts),
          agent: {
            status: codexClient.closed ? "disconnected" : "ready",
            platformFamily: codexClient.initializeResult?.platformFamily ?? null,
            platformOs: codexClient.initializeResult?.platformOs ?? null,
          },
          security: {
            sandbox: "workspace-write",
            approvalPolicy: "on-request",
            devAuthBypass: config.devAuthBypass,
          },
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/events") {
        setSecurityHeaders(response);
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.write(": connected\n\n");
        const afterId = request.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0;
        const unsubscribe = eventHub.subscribe({ afterId, onEvent: (event) => writeSseEvent(response, event) });
        const heartbeat = setInterval(() => response.write(": heartbeat\n\n"), 20_000);
        heartbeat.unref();
        request.on("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/files") {
        const rpc = sanitizeRpcRequest(
          { method: "fuzzyFileSearch", params: { query: url.searchParams.get("q") ?? "" } },
          config,
        );
        const result = await codexClient.request(rpc.method, rpc.params);
        sendJson(response, 200, normalizeFileSearchResult(result, config.workspace));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/rpc") {
        assertSameOrigin(request);
        const body = await readJson(request, 256 * 1024);
        const rpc = sanitizeRpcRequest(body, config);
        audit(actor, "rpc.request", { method: rpc.method });
        const result = await codexClient.request(rpc.method, rpc.params);
        sendJson(response, 200, { result });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/rpc/respond") {
        assertSameOrigin(request);
        const body = await readJson(request, 64 * 1024);
        const pending = pendingServerRequests.get(body.id);
        if (!pending) throw new PublicError(404, "SERVER_REQUEST_NOT_FOUND", "Pending app-server request was not found");
        const result = sanitizeServerResponse(pending.method, body.result);
        codexClient.respond(body.id, result);
        pendingServerRequests.delete(body.id);
        audit(actor, "rpc.respond", { method: pending.method, requestId: String(body.id) });
        eventHub.publish("codex.request.resolved", { id: body.id, method: pending.method });
        sendJson(response, 200, { ok: true });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/uploads") {
        assertSameOrigin(request);
        const maxBodyBytes = Math.ceil(config.maxUploadBytes / 3) * 4 + 16 * 1024;
        const body = await readJson(request, maxBodyBytes);
        const result = await saveImageUpload(body, config);
        audit(actor, "image.upload", { mimeType: result.mimeType, size: result.size });
        sendJson(response, 201, { upload: result });
        return;
      }

      if (request.method === "GET" && (await serveStatic(response, config.webRoot, url.pathname))) return;
      throw new PublicError(404, "NOT_FOUND", "Page not found");
    } catch (error) {
      const { status, body } = toErrorBody(error);
      if (!response.headersSent) sendJson(response, status, body);
      else response.end();
    }
  });

  server.on("upgrade", async (request, socket, head) => {
    try {
      if (!isPreviewHost(request.headers.host, config.previewSuffix)) {
        socket.destroy();
        return;
      }
      await authenticateRequest(request, config, verifier);
      const port = parsePreviewPort(request.headers.host, config.previewSuffix, config.previewPorts);
      if (!port) throw new PublicError(403, "PREVIEW_NOT_ALLOWED", "Preview port is not allowlisted");
      proxyPreviewUpgrade(request, socket, head, port);
    } catch (error) {
      const status = error instanceof PublicError ? error.status : 500;
      socket.end(`HTTP/1.1 ${status} Error\r\nConnection: close\r\n\r\n`);
    }
  });

  return server;
}
