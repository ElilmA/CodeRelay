import path from "node:path";
import { pathToFileURL } from "node:url";

import { AccessJwtVerifier } from "./access-auth.js";
import { createCodeRelayServer } from "./app.js";
import { startCodexClient } from "./codex-client.js";
import { loadConfig } from "./config.js";

export function createAccessVerifier(config) {
  if (config.devAuthBypass) return null;
  return new AccessJwtVerifier(config.access);
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function closeServer(server) {
  if (!server.listening) return Promise.resolve();
  server.closeIdleConnections?.();
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

export async function startCodeRelay({
  config: providedConfig,
  env = process.env,
  loadConfigImpl = loadConfig,
  startCodexClientImpl = startCodexClient,
  createServerImpl = createCodeRelayServer,
  createVerifierImpl = createAccessVerifier,
  logger = console,
} = {}) {
  const config = providedConfig ?? loadConfigImpl(env);
  const verifier = createVerifierImpl(config);
  let codexClient;
  let server;

  try {
    codexClient = await startCodexClientImpl({ cwd: config.workspace });
    server = createServerImpl({ config, codexClient, verifier });
    await listen(server, config.port, config.host);
  } catch (error) {
    codexClient?.stop?.();
    if (server?.listening) await closeServer(server).catch(() => {});
    throw error;
  }

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : config.port;
  logger.info(`CodeRelay ready at http://${config.host}:${port} (${path.basename(config.workspace)})`);
  let stopped = false;

  return {
    config,
    codexClient,
    server,
    verifier,
    async stop() {
      if (stopped) return;
      stopped = true;
      await closeServer(server);
      codexClient.stop?.();
    },
  };
}

async function main() {
  let runtime;
  try {
    runtime = await startCodeRelay();
  } catch (error) {
    console.error(`CodeRelay failed to start: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.info(`CodeRelay received ${signal}; shutting down`);
    try {
      await runtime.stop();
    } catch (error) {
      console.error(`CodeRelay shutdown failed: ${error.message}`);
      process.exitCode = 1;
    }
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

const entryUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (entryUrl === import.meta.url) main();
