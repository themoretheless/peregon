import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";

import { initSync, process_request } from "../src/generated/peregon_engine/peregon_engine.js";
import { computeExecutePlanStepCacheKey } from "../src/runtime/cache-key.ts";
import { buildExecutionPlanRequest, PREVIEW_ROWS } from "../src/runtime/index.ts";

const ROWS = 16_000;
const ITERATIONS = 7;

const engine = initSync({
  module: await readFile(
    new URL("../src/generated/peregon_engine/peregon_engine_bg.wasm", import.meta.url),
  ),
});

const sourceText = (seed) => JSON.stringify({
  rows: Array.from({ length: ROWS }, (_, index) => ({
    id: `row-${seed}-${index}`,
    name: `Магазин ${index}`,
    state: index % 2,
    area: { size: index % 100 },
  })),
});

const condition = (index) => ({
  kind: "condition",
  field: index % 2 ? "area.size" : "state",
  quantifier: "one",
  operator: "greater_or_equal",
  value: "0",
});

const planFor = (seed, conditions) => buildExecutionPlanRequest({
  version: 2,
  id: "bench",
  revision: 1,
  nodes: [
    { id: "source", type: "source.json", position: { x: 0, y: 0 }, config: { text: sourceText(seed), arrayPath: "/rows" } },
    {
      id: "filter",
      type: "transform.filter",
      position: { x: 1, y: 0 },
      config: {
        expression: {
          kind: "group",
          operator: "and",
          children: Array.from({ length: conditions }, (_, index) => condition(index)),
        },
      },
    },
    { id: "out", type: "sink.json", position: { x: 2, y: 0 }, config: { fields: ["id"] } },
  ],
  connections: [
    { id: "a", from: { nodeId: "source", port: "records" }, to: { nodeId: "filter", port: "records" } },
    { id: "b", from: { nodeId: "filter", port: "matched" }, to: { nodeId: "out", port: "records" } },
  ],
}, { previewLimit: PREVIEW_ROWS });

const median = (values) => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
const execute = (request) => {
  const response = JSON.parse(process_request(request));
  if (!response.ok) throw new Error(JSON.stringify(response.diagnostics));
  return response;
};

const results = [];
let seed = 0;
for (const conditions of [1, 8, 32]) {
  const cold = [];
  const filter = [];
  const cached = [];
  for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
    // A new seed keeps every cold run out of the engine's plan cache.
    const request = JSON.stringify(planFor(seed += 1, conditions));
    const started = performance.now();
    filter.push(execute(request).nodes.filter.stats.duration_ms);
    cold.push(performance.now() - started);
    cached.push(execute(request).nodes.source.stats.duration_ms);
  }
  results.push({
    scenario: `${ROWS} rows, ${conditions} conditions`,
    "full response p50 ms": median(cold).toFixed(1),
    "filter p50 ms": median(filter).toFixed(1),
    "cached source p50 ms": median(cached).toFixed(2),
  });
}
console.table(results);

const config = { data: sourceText(0), format: "json", path: "/rows", csv_delimiter: "," };
const keys = [];
for (let iteration = 0; iteration < ITERATIONS; iteration += 1) {
  const started = performance.now();
  computeExecutePlanStepCacheKey({ node_type: "source", config });
  keys.push(performance.now() - started);
}
console.log(`cache key p50: ${median(keys).toFixed(1)} ms for ${(config.data.length / 1024 / 1024).toFixed(2)} MiB`);
console.log(`WASM memory after the run: ${(engine.memory.buffer.byteLength / 1024 / 1024).toFixed(1)} MiB`);
