import http from "node:http";
import net from "node:net";

export function hostnameFromHeader(hostHeader) {
  if (typeof hostHeader !== "string" || hostHeader.length === 0 || hostHeader.length > 300) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isPreviewHost(hostHeader, suffix) {
  if (!suffix) return false;
  const hostname = hostnameFromHeader(hostHeader);
  if (!hostname || !hostname.endsWith(`.${suffix}`)) return false;
  const prefix = hostname.slice(0, -(suffix.length + 1));
  return /^p[1-9][0-9]{0,4}$/.test(prefix);
}

export function parsePreviewPort(hostHeader, suffix, allowedPorts) {
  if (!suffix || !(allowedPorts instanceof Set)) return null;
  const hostname = hostnameFromHeader(hostHeader);
  if (!hostname || !isPreviewHost(hostHeader, suffix)) return null;
  const prefix = hostname.slice(0, -(suffix.length + 1));
  const port = Number(prefix.slice(1));
  return allowedPorts.has(port) ? port : null;
}

export function previewUrls(suffix, allowedPorts) {
  if (!suffix) return [];
  return [...allowedPorts]
    .sort((left, right) => left - right)
    .map((port) => ({ port, url: `https://p${port}.${suffix}` }));
}

function filteredHeaders(headers, port) {
  const result = { ...headers, host: `127.0.0.1:${port}` };
  delete result["cf-access-jwt-assertion"];
  delete result["cf-connecting-ip"];
  delete result["cf-ray"];
  if (typeof result.cookie === "string") {
    result.cookie = result.cookie
      .split(";")
      .map((value) => value.trim())
      .filter((value) => !value.toLowerCase().startsWith("cf_authorization="))
      .join("; ");
    if (!result.cookie) delete result.cookie;
  }
  return result;
}

export function proxyPreviewHttp(request, response, port) {
  const upstream = http.request(
    {
      host: "127.0.0.1",
      port,
      method: request.method,
      path: request.url,
      headers: filteredHeaders(request.headers, port),
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstream.setTimeout(30_000, () => upstream.destroy(new Error("Preview upstream timed out")));
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    response.end("Preview service is unavailable");
  });
  request.pipe(upstream);
}

export function proxyPreviewUpgrade(request, socket, head, port) {
  const upstream = net.connect(port, "127.0.0.1");
  upstream.setTimeout(30_000, () => upstream.destroy());
  upstream.on("connect", () => {
    const headers = filteredHeaders(request.headers, port);
    const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`];
    for (const [name, value] of Object.entries(headers)) {
      if (Array.isArray(value)) for (const item of value) lines.push(`${name}: ${item}`);
      else if (value !== undefined) lines.push(`${name}: ${value}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}
