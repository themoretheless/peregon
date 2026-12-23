import assert from "node:assert/strict";
import test from "node:test";

import { JsonEngineClient } from "../src/engine/client.ts";

const request = { action: "tokenize_json", source: "[]" };

const createClient = () => {
  const workers = [];
  const client = new JsonEngineClient(() => {
    const worker = {
      sent: [],
      terminated: false,
      postMessage(message) { this.sent.push(message); },
      terminate() { this.terminated = true; },
      reply(message) { this.onmessage({ data: message }); },
      fail(message) { this.onerror({ message }); },
    };
    workers.push(worker);
    return worker;
  });
  return { client, workers };
};

test("a request after a worker failure runs in a new worker", async () => {
  const { client, workers } = createClient();
  const lost = client.request(request);
  workers[0].fail("load failed");
  await assert.rejects(lost, /load failed/);
  assert.equal(workers[0].terminated, true);

  const next = client.request(request);
  assert.equal(workers.length, 2);
  workers[1].reply({ id: workers[1].sent[0].id, response: "ok", durationMs: 1, engineVersion: "1" });
  assert.equal((await next).response, "ok");
});

test("a failed worker is replaced on demand, not in a loop", () => {
  const { workers } = createClient();
  workers[0].fail("load failed");
  workers[0].fail("again");
  assert.equal(workers.length, 1);
});

test("an engine error rejects one request and keeps the worker", async () => {
  const { client, workers } = createClient();
  const failed = client.request(request);
  workers[0].reply({ id: 1, error: "bad input" });
  await assert.rejects(failed, /bad input/);
  client.request(request);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].sent.length, 2);
});

test("a terminated client rejects pending and later requests", async () => {
  const { client, workers } = createClient();
  const pending = client.request(request);
  client.terminate();
  await assert.rejects(pending, /остановлен/);
  await assert.rejects(client.request(request), /остановлен/);
  assert.equal(workers.length, 1);
});
