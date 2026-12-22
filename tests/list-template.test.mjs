import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { initSync, process_request } from "../src/generated/peregon_engine/peregon_engine.js";
import { buildExecutionPlanRequest } from "../src/runtime/index.ts";
import { listPreviewContent } from "../src/runtime/preview-content.ts";

initSync({
  module: await readFile(
    new URL("../src/generated/peregon_engine/peregon_engine_bg.wasm", import.meta.url),
  ),
});

const run = (text, sinkConfig = {}) => {
  const request = buildExecutionPlanRequest({
    version: 2,
    id: "list-template",
    revision: 1,
    nodes: [
      { id: "list", type: "source.list", position: { x: 0, y: 0 }, config: { text } },
      { id: "out", type: "sink.template", position: { x: 1, y: 0 }, config: { delimiter: "|", ...sinkConfig } },
    ],
    connections: [
      { id: "edge", from: { nodeId: "list", port: "values" }, to: { nodeId: "out", port: "values" } },
    ],
  });
  return JSON.parse(process_request(JSON.stringify(request)));
};

test("a list flows through a template in the bundled engine", () => {
  const response = run('"A1",\n\'B2\',\nC3', { template: "<{value}:{value}>" });

  assert.equal(response.ok, true, JSON.stringify(response.diagnostics));
  assert.equal(response.sink_outputs.out, "<A1:A1>|<B2:B2>|<C3:C3>");
  assert.equal(listPreviewContent(response.nodes.list), "A1\nB2\nC3");
  assert.equal(response.nodes.list.stats.output_items, 3);
});

test("separators inside quotes, duplicates and order survive", () => {
  const response = run('"b, c",a,"b, c",\n"x\ny",é😀', { template: "{value}" });
  assert.equal(response.sink_outputs.out, "b, c|a|b, c|x\ny|é😀");
});

test("quotes written in the template are kept as they are", () => {
  assert.equal(run("A1,B2", { template: '"{value}"' }).sink_outputs.out, '"A1"|"B2"');
  assert.equal(run("A1", { template: "f({value}|1)" }).sink_outputs.out, "f(A1|1)");
});

test("outer quotes left in a value are stripped only on request", () => {
  const source = `"'A'"`;
  assert.equal(run(source, { template: "{value}", stripOuterQuotes: true }).sink_outputs.out, "A");
  assert.equal(run(source, { template: "{value}", stripOuterQuotes: false }).sink_outputs.out, "'A'");
});

test("an empty list produces an empty output instead of an error", () => {
  const response = run("");
  assert.equal(response.ok, true, JSON.stringify(response.diagnostics));
  assert.equal(response.sink_outputs.out, "");
});

test("an unterminated quote is reported on the list node", () => {
  const response = run('"AAA');
  assert.equal(response.ok, false);
  assert.equal(response.nodes.list.ok, false);
  assert.equal(response.nodes.list.diagnostics[0].code, "invalid_source");
});
