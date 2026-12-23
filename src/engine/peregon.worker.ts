/// <reference lib="webworker" />

import init, {
  engine_version,
  process_request,
} from "../generated/peregon_engine/peregon_engine.js";
import type { EngineRequest } from "./types";

interface IncomingMessage {
  id: number;
  request: EngineRequest;
}

let wasmReady: Promise<unknown> | undefined;

/** Keeps a finished load, but lets the next request retry a failed one. */
const ready = (): Promise<unknown> => wasmReady ??= init().catch((error: unknown) => {
  wasmReady = undefined;
  throw error;
});

// Load ahead of the first request; that request reports a failure, if any.
ready().catch(() => {});

self.onmessage = async (event: MessageEvent<IncomingMessage>) => {
  const { id, request } = event.data;
  const startedAt = performance.now();

  try {
    await ready();
    const response = JSON.parse(process_request(JSON.stringify(request)));
    self.postMessage({
      id,
      response,
      durationMs: performance.now() - startedAt,
      engineVersion: engine_version(),
    });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : "WASM-модуль не ответил",
    });
  }
};
