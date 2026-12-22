import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createPipelineV2, parsePipelineFile } from "../src/flow/document.ts";
import { toGraphV2 } from "../src/flow/model.ts";
import { primarySourcePath, splitBySourcePath } from "../src/flow/source-paths.ts";
import { initSync, process_request } from "../src/generated/peregon_engine/peregon_engine.js";
import { decodePipelineV2, encodePipelineV2 } from "../src/pipeline/model.ts";
import { buildExecutionPlanRequest } from "../src/runtime/index.ts";

initSync({
  module: await readFile(
    new URL("../src/generated/peregon_engine/peregon_engine_bg.wasm", import.meta.url),
  ),
});

const json = JSON.stringify({
  stores: [{ name: "Москва", state: 1 }, { name: "Курск", state: 0 }],
  people: [{ email: "a@example.com", state: 1 }, { email: "b@example.com", state: 0 }],
});
const source = { id: "source", kind: "source", title: "JSON", x: 0, y: 0, json, sourceFormat: "json" };
const fields = (id, selectedPath, field) =>
  ({ id, kind: "fields", title: id, x: 1, y: 0, selectedPath, selectedFields: [field] });
const output = (id) => ({ id, kind: "output", title: id, x: 2, y: 0, outputFormat: "flat", delimiter: "|" });
const active = {
  id: "active", kind: "condition", title: "active", x: 1, y: 0,
  filterExpression: { id: 1, kind: "condition", field: "state", quantifier: "one", operator: "equal", value: "1" },
};
const link = (from, to) => ({ id: `${from}-${to}`, from, to });

const run = (nodes, edges) => {
  const steps = splitBySourcePath(nodes, edges, () => "/stores");
  const request = buildExecutionPlanRequest(toGraphV2(steps.nodes, steps.edges), { legacyNodes: steps.nodes });
  return { steps, response: JSON.parse(process_request(JSON.stringify(request))) };
};

const branches = [fields("stores", "/stores", "name"), fields("people", "/people", "email")];

test("branches of one source each read the array they selected", () => {
  const { steps, response } = run(
    [source, ...branches, output("a"), output("b")],
    [link("source", "stores"), link("source", "people"), link("stores", "a"), link("people", "b")],
  );
  assert.equal(response.ok, true, JSON.stringify(response.diagnostics));
  assert.deepEqual(response.sink_outputs, { a: "Москва|Курск", b: "a@example.com|b@example.com" });
  assert.equal(steps.inputStepByNodeId.get("stores"), "source");
  const peopleInput = steps.inputStepByNodeId.get("people");
  assert.notEqual(peopleInput, "source");
  assert.equal(response.nodes[peopleInput].preview[0].email, "a@example.com");
});

test("a filter shared by both branches runs for each array", () => {
  const { response } = run(
    [source, active, ...branches, output("a"), output("b")],
    [
      link("source", "active"), link("active", "stores"), link("active", "people"),
      link("stores", "a"), link("people", "b"),
    ],
  );
  assert.equal(response.ok, true, JSON.stringify(response.diagnostics));
  assert.deepEqual(response.sink_outputs, { a: "Москва", b: "a@example.com" });
});

test("a graph with one array keeps its nodes, ids and connections", () => {
  const nodes = [source, active, fields("stores", "/stores", "name"), fields("again", "/stores", "name"), output("a")];
  const edges = [link("source", "active"), link("active", "stores"), link("active", "again"), link("stores", "a")];
  const steps = splitBySourcePath(nodes, edges, () => "/other");
  assert.deepEqual(steps.nodes, [{ ...source, selectedPath: "/stores" }, ...nodes.slice(1)]);
  assert.deepEqual(steps.edges.map(({ id }) => id).sort(), edges.map(({ id }) => id).sort());
});

test("the projection nearest the source chooses the array", () => {
  const nodes = [source, fields("second", "/people", "name"), fields("first", "/stores", "name")];
  const edges = [link("source", "first"), link("first", "second")];
  assert.equal(primarySourcePath("source", nodes, edges), "/stores");
  assert.equal(splitBySourcePath(nodes, edges, () => "").nodes.length, 3);
});

test("a source without projections uses the fallback, and copies avoid existing ids", () => {
  const alone = splitBySourcePath([source, output("a")], [link("source", "a")], () => "/people");
  assert.equal(alone.nodes[0].selectedPath, "/people");

  const nodes = [source, { ...source, id: "source#2" }, ...branches];
  const steps = splitBySourcePath(nodes, [link("source", "stores"), link("source", "people")], () => "");
  assert.equal(new Set(steps.nodes.map(({ id }) => id)).size, steps.nodes.length);
});

test("a cyclic graph terminates and is left to graph validation", () => {
  const nodes = [active, { ...active, id: "other" }, fields("stores", "/stores", "name")];
  const edges = [link("active", "other"), link("other", "active"), link("other", "stores")];
  assert.doesNotThrow(() => splitBySourcePath(nodes, edges, () => ""));
});

test("a saved file keeps the array of every branch", () => {
  const nodes = [source, ...branches];
  const edges = [link("source", "stores"), link("source", "people")];
  const file = encodePipelineV2(createPipelineV2({
    title: "Две ветки", view: { panX: 1, panY: 2, zoom: 0.8 }, nodes, edges,
  }));
  assert.equal(decodePipelineV2(JSON.parse(file)).graph.nodes[0].config.arrayPath, "/stores");

  const loaded = parsePipelineFile(JSON.parse(file));
  assert.equal(loaded.title, "Две ветки");
  assert.deepEqual(
    loaded.nodes.filter(({ kind }) => kind === "fields").map(({ selectedPath }) => selectedPath),
    ["/stores", "/people"],
  );
});

test("a file saved before branches had their own array still loads", () => {
  const file = createPipelineV2({
    title: "Старый файл", view: { panX: 0, panY: 0, zoom: 1 },
    nodes: [source, branches[1]], edges: [link("source", "people")],
  });
  const old = JSON.parse(JSON.stringify(file));
  delete old.graph.nodes[1].config.selectedPath;
  assert.equal(parsePipelineFile(old).nodes[1].selectedPath, "/people");
});
