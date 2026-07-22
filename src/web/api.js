async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: options.body === undefined
      ? options.headers
      : { "content-type": "application/json", ...options.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.error?.message ?? `请求失败 (${response.status})`);
    error.code = body?.error?.code ?? "REQUEST_FAILED";
    error.status = response.status;
    throw error;
  }
  return body;
}

export const api = {
  bootstrap: () => requestJson("/api/bootstrap"),
  rpc: (method, params = {}) => requestJson("/api/rpc", { method: "POST", body: JSON.stringify({ method, params }) }),
  respond: (id, result) => requestJson("/api/rpc/respond", { method: "POST", body: JSON.stringify({ id, result }) }),
  files: (query) => requestJson(`/api/files?q=${encodeURIComponent(query)}`),
  upload: (payload) => requestJson("/api/uploads", { method: "POST", body: JSON.stringify(payload) }),
};

export function openEventStream(handlers) {
  const source = new EventSource("/api/events");
  source.onopen = () => handlers.open?.();
  source.onerror = () => handlers.error?.();
  for (const type of ["codex.notification", "codex.request", "codex.request.resolved", "gateway.status", "gateway.diagnostic"]) {
    source.addEventListener(type, (event) => {
      try {
        handlers.event?.(type, JSON.parse(event.data), event.lastEventId);
      } catch {
        handlers.invalid?.(type);
      }
    });
  }
  return () => source.close();
}
