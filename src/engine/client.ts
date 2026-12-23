import type { EngineRequest, TimedResponse } from "./types.ts";

interface WorkerSuccess<T> extends TimedResponse<T> {
  id: number;
}

interface WorkerFailure {
  id: number;
  error: string;
}

const startWorker = (): Worker =>
  new Worker(new URL("./peregon.worker.ts", import.meta.url), {
    type: "module",
    name: "peregon-wasm",
  });

export class JsonEngineClient {
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private terminated = false;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: TimedResponse<unknown>) => void;
      reject: (reason: Error) => void;
    }
  >();

  constructor(createWorker: () => Worker = startWorker) {
    this.createWorker = createWorker;
    this.connect();
  }

  request<T>(request: EngineRequest): Promise<TimedResponse<T>> {
    if (this.terminated) return Promise.reject(new Error("WASM-процесс остановлен"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const worker = this.worker ?? this.connect();
      this.pending.set(id, {
        resolve: resolve as (value: TimedResponse<unknown>) => void,
        reject,
      });
      worker.postMessage({ id, request });
    });
  }

  terminate() {
    this.terminated = true;
    this.disconnect(new Error("WASM-процесс остановлен"));
  }

  private connect(): Worker {
    const worker = this.createWorker();
    worker.onmessage = (event: MessageEvent<WorkerSuccess<unknown> | WorkerFailure>) => {
      const message = event.data;
      const promise = this.pending.get(message.id);
      if (!promise) return;

      this.pending.delete(message.id);
      if ("error" in message) {
        promise.reject(new Error(message.error));
      } else {
        promise.resolve({
          response: message.response,
          durationMs: message.durationMs,
          engineVersion: message.engineVersion,
        });
      }
    };
    // A worker that failed to load never answers again, so it is dropped here
    // and the next request starts a fresh one.
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      this.disconnect(new Error(event.message || "Ошибка фонового WASM-процесса"));
    };
    this.worker = worker;
    return worker;
  }

  private disconnect(reason: Error) {
    this.worker?.terminate();
    this.worker = null;
    for (const promise of this.pending.values()) promise.reject(reason);
    this.pending.clear();
  }
}
