import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import readline from "node:readline";

export class CodexRpcError extends Error {
  constructor(error) {
    super(typeof error?.message === "string" ? error.message : "Codex app-server request failed");
    this.name = "CodexRpcError";
    this.rpcCode = error?.code;
    this.data = error?.data;
  }
}

function redactDiagnostic(value) {
  return value
    .replace(/(?:bearer\s+)?[A-Za-z0-9_-]{24,}/gi, "[REDACTED]")
    .replace(/([?&](?:token|key|secret)=)[^&\s]+/gi, "$1[REDACTED]");
}

export class JsonLineRpcClient extends EventEmitter {
  constructor({ readable, writable, diagnostics, requestTimeoutMs = 30_000 }) {
    super();
    this.writable = writable;
    this.requestTimeoutMs = requestTimeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.pendingServerRequests = new Set();
    this.closed = false;

    this.outputLines = readline.createInterface({ input: readable, crlfDelay: Infinity });
    this.outputLines.on("line", (line) => this.#onLine(line));
    this.outputLines.on("close", () => this.close(new Error("Codex app-server transport closed")));

    if (diagnostics) {
      this.diagnosticLines = readline.createInterface({ input: diagnostics, crlfDelay: Infinity });
      this.diagnosticLines.on("line", (line) => this.emit("diagnostic", redactDiagnostic(line)));
    }
  }

  request(method, params = {}) {
    if (this.closed) return Promise.reject(new Error("Codex app-server transport closed"));
    const id = this.nextId++;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.#write({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params) {
    const message = { method };
    if (params !== undefined) message.params = params;
    this.#write(message);
  }

  respond(id, result, error) {
    if (!this.pendingServerRequests.has(id)) {
      throw new Error(`Codex server request ${String(id)} is not pending`);
    }
    this.pendingServerRequests.delete(id);
    this.#write(error === undefined ? { id, result } : { id, error });
  }

  close(reason = new Error("Codex app-server transport closed")) {
    if (this.closed) return;
    this.closed = true;
    this.outputLines.close();
    this.diagnosticLines?.close();

    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(reason);
    }
    this.pending.clear();
    this.pendingServerRequests.clear();
    this.emit("close", reason);
  }

  #write(message) {
    if (this.closed || !this.writable.writable) {
      throw new Error("Codex app-server transport closed");
    }
    this.writable.write(`${JSON.stringify(message)}\n`);
  }

  #onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;

    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      this.emit("diagnostic", "Codex app-server emitted a non-JSON line");
      return;
    }

    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        this.emit("diagnostic", `Codex app-server returned an unknown response id: ${String(message.id)}`);
        return;
      }

      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error !== undefined) pending.reject(new CodexRpcError(message.error));
      else pending.resolve(message.result);
      return;
    }

    if (message.id !== undefined && typeof message.method === "string") {
      this.pendingServerRequests.add(message.id);
      this.emit("request", message);
      return;
    }

    if (typeof message.method === "string") {
      this.emit("notification", message);
      return;
    }

    this.emit("diagnostic", "Codex app-server emitted an unknown JSONL message");
  }
}

export async function startCodexClient({
  cwd,
  command = process.platform === "win32" ? "codex.cmd" : "codex",
  spawnProcess = spawn,
  requestTimeoutMs = 30_000,
} = {}) {
  const child = spawnProcess(command, ["app-server", "--listen", "stdio://"], {
    cwd,
    shell: process.platform === "win32",
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const client = new JsonLineRpcClient({
    readable: child.stdout,
    writable: child.stdin,
    diagnostics: child.stderr,
    requestTimeoutMs,
  });

  child.on("error", (error) => client.close(error));
  child.on("exit", (code, signal) => {
    client.close(new Error(`Codex app-server exited (${code ?? "no code"}${signal ? `, ${signal}` : ""})`));
  });

  const initializeResult = await client.request("initialize", {
    clientInfo: {
      name: "coderelay",
      title: "CodeRelay",
      version: "0.1.0",
    },
    capabilities: {
      experimentalApi: true,
    },
  });
  client.notify("initialized");

  client.initializeResult = initializeResult;
  client.process = child;
  client.stop = () => {
    child.kill();
    client.close();
  };
  return client;
}

