// Pins what a graph means, whatever engine runs it. Every case goes through the
// real plan compiler and the bundled WASM, so a new engine has to match it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { initSync, process_request } from "../src/generated/peregon_engine/peregon_engine.js";
import { buildExecutionPlanRequest } from "../src/runtime/index.ts";

initSync({
  module: await readFile(
    new URL("../src/generated/peregon_engine/peregon_engine_bg.wasm", import.meta.url),
  ),
});

const PORTS = { "source.list": "values", "transform.filter": "matched", "transform.project": "matched" };

/** Runs a straight chain of `[type, config]` blocks named n0, n1, … */
const run = (...blocks) => {
  const nodes = blocks.map(([type, config], index) => ({
    id: `n${index}`, type, position: { x: index, y: 0 }, config,
  }));
  const connections = nodes.slice(1).map((node, index) => {
    const from = nodes[index];
    return {
      id: `c${index}`,
      from: { nodeId: from.id, port: PORTS[from.type] ?? "records" },
      to: { nodeId: node.id, port: node.type === "sink.template" ? "values" : "records" },
    };
  });
  const request = buildExecutionPlanRequest({ version: 2, id: "golden", revision: 1, nodes, connections });
  const response = JSON.parse(process_request(JSON.stringify(request)));
  const last = `n${blocks.length - 1}`;
  return {
    response,
    node: response.nodes[last],
    rows: response.nodes[last].preview,
    output: response.sink_outputs[last],
    code: response.diagnostics[0]?.code,
    message: response.diagnostics[0]?.message,
  };
};

const json = (value, arrayPath = "") =>
  ["source.json", { text: typeof value === "string" ? value : JSON.stringify(value), arrayPath }];
const csv = (text, csvDelimiter = ",") => ["source.csv", { text, csvDelimiter }];
const project = (...fields) => ["transform.project", { fields }];
const where = (field, operator, value = "", quantifier = "one") =>
  ({ kind: "condition", field, operator, value, quantifier });
const filter = (expression) => ["transform.filter", { expression }];
const sink = (format, config = {}) => [`sink.${format}`, config];

const ids = (rows) => rows.map((row) => row.id);
const passing = (data, ...condition) => ids(run(json(data), filter(where(...condition))).rows);

const MIXED = [
  { id: 1, v: null },
  { id: 2 },
  { id: 3, v: "" },
  { id: 4, v: 0 },
  { id: 5, v: "0" },
  { id: 6, v: false },
  { id: 7, v: [1, 2] },
  { id: 8, v: { a: 1 } },
  { id: 9, v: "10" },
  { id: 10, v: 10 },
];

test("null, a missing field and an empty string are three different things", () => {
  assert.deepEqual(passing(MIXED, "v", "exists"), [1, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(passing(MIXED, "v", "not_exists"), [2]);
  assert.deepEqual(passing(MIXED, "v", "equal", "null"), [1]);
  assert.deepEqual(passing(MIXED, "v", "equal", ""), [3]);
  // A missing field satisfies no comparison, not even "not equal".
  assert.deepEqual(passing(MIXED, "v", "not_equal", "10"), [1, 3, 4, 5, 7, 8]);
});

test("numbers compare as numbers and strings as text", () => {
  assert.deepEqual(passing(MIXED, "v", "equal", "10"), [9, 10]);
  assert.deepEqual(passing(MIXED, "v", "equal", "10.0"), [10]);
  assert.deepEqual(passing(MIXED, "v", "equal", "0"), [4, 5]);
  assert.deepEqual(passing(MIXED, "v", "equal", "false"), [6]);
  assert.deepEqual(passing(MIXED, "v", "greater_than", "5"), [10]);
  assert.deepEqual(passing(MIXED, "v", "less_or_equal", "5"), [3, 4, 5, 9]);
  const large = json('[{"id":1,"v":9007199254740993},{"id":2,"v":9007199254740992}]');
  assert.deepEqual(ids(run(large, filter(where("v", "equal", "9007199254740993"))).rows), [1]);
});

test("text operators see arrays and objects as their JSON", () => {
  assert.deepEqual(passing(MIXED, "v", "contains", "1"), [7, 8, 9, 10]);
  assert.deepEqual(passing(MIXED, "v", "starts_with", "1"), [9, 10]);
  assert.deepEqual(passing(MIXED, "v", "ends_with", "0"), [4, 5, 9, 10]);
  assert.deepEqual(passing(MIXED, "v", "contains", ""), [1, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("paths, wildcards and quantifiers", () => {
  const data = [
    { id: 1, t: ["a", "b"], o: { k: 1 } },
    { id: 2, t: [], o: { k: 2 } },
    { id: 3, t: "a", o: null },
    { id: 4, o: { k: [1, 2] } },
    { id: 5, t: ["b", "a"] },
  ];
  assert.deepEqual(passing(data, "t[*]", "equal", "a", "one"), [1]);
  assert.deepEqual(passing(data, "t[*]", "equal", "a", "any"), [1, 5]);
  // "all" needs at least one value; "none" holds for an empty or missing array.
  assert.deepEqual(passing(data, "t[*]", "equal", "a", "all"), []);
  assert.deepEqual(passing(data, "t[*]", "equal", "a", "none"), [2, 3, 4]);
  assert.deepEqual(passing(data, "t[1]", "equal", "a"), [5]);
  assert.deepEqual(passing(data, "o.k", "greater_than", "1"), [2]);
  assert.deepEqual(passing(data, "$.o.k", "equal", "2"), [2]);
  assert.deepEqual(passing(data, "o.k[*]", "equal", "2", "any"), [4]);
  // The wildcard also walks the values of an object, including the row itself.
  assert.deepEqual(passing(data, "o[*]", "equal", "1", "any"), [1]);
  assert.deepEqual(passing(data, "$[*]", "equal", "a", "any"), [3]);
  assert.deepEqual(run(json([5, "x", null, 10, [7]]), filter(where("$", "greater_than", "4"))).rows, [5, "x", 10]);
});

test("groups and negation", () => {
  const group = (operator, ...children) => ({ kind: "group", operator, children });
  const matched = (expression) => ids(run(json(MIXED), filter(expression)).rows);
  // Negation is of the whole condition, so rows without the field pass.
  assert.deepEqual(matched({ kind: "not", child: where("v", "equal", "10") }), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(
    matched(group("or", where("id", "equal", "1"), group("and", where("id", "greater_than", "8"), where("v", "equal", "10")))),
    [1, 9, 10],
  );
});

test("a filter after a projection sees only the projected row", () => {
  const data = json([{ id: 1, a: 1, b: 9 }, { id: 2, b: 1 }]);
  // A projected field is always present; a missing one became null.
  assert.deepEqual(run(data, project("id", "a")).rows, [{ id: 1, a: 1 }, { id: 2, a: null }]);
  assert.deepEqual(ids(run(data, project("id", "a"), filter(where("a", "exists"))).rows), [1, 2]);
  assert.deepEqual(ids(run(data, project("id", "a"), filter(where("a", "not_exists"))).rows), []);
  // The removed field must not be reachable through the root either.
  assert.deepEqual(ids(run(data, project("id", "a"), filter(where("$[*]", "equal", "9", "any"))).rows), []);
  assert.equal(run(data, project("id", "a"), filter(where("b", "equal", "9"))).code, "field_not_in_input_schema");
});

test("items that are not objects are skipped by projections and outputs", () => {
  const data = json([{ id: 1 }, 5, null, [1], { id: 2 }]);
  const projected = run(data, project("id"));
  assert.deepEqual(projected.rows, [{ id: 1 }, { id: 2 }]);
  assert.equal(projected.node.stats.skipped_items, 3);
  const written = run(data, sink("json"));
  assert.deepEqual(JSON.parse(written.output), [{ id: 1 }, { id: 2 }]);
  assert.equal(written.node.stats.skipped_items, 3);
});

const VALUES = [
  { n: "a,b", v: 1 }, { n: "a,b", v: null }, { n: "", v: 2.5 },
  { n: 'q"x', v: true }, { v: [1, "z"] }, { n: "a,b", v: 1 },
];

test("flat output: empty values, duplicates and quoting", () => {
  const flat = (config) => run(json(VALUES), sink("flat", { delimiter: "|", ...config }));
  const all = flat({});
  assert.equal(all.output, 'a,b|1|a,b|2.5|"q""x"|true|"[1,""z""]"|a,b|1');
  assert.equal(all.node.stats.empty_values, 3);
  assert.equal(all.node.stats.values, 9);
  assert.equal(flat({ unique: true }).output, 'a,b|1|2.5|"q""x"|true|"[1,""z""]"');
  assert.equal(flat({ skipEmpty: false }).output, 'a,b|1|a,b|||2.5|"q""x"|true||"[1,""z""]"|a,b|1');
});

test("csv output", () => {
  assert.equal(
    run(json(VALUES), sink("csv")).output,
    'n,v\n"a,b",1\n"a,b",\n,2.5\n"q""x",true\n,"[1,""z""]"\n"a,b",1',
  );
  assert.equal(
    run(json(VALUES.slice(0, 2)), sink("csv", { csvDelimiter: ";", quoteAll: true, includeHeader: false })).output,
    '"a,b";"1"\n"a,b";""',
  );
  assert.equal(run(json([{ b: 1, a: 2 }]), sink("csv", { fields: ["b", "a"] })).output, "b,a\n1,2");
  assert.equal(run(json([{ b: 1, a: 2 }]), project("b", "a"), sink("csv")).output, "b,a\n1,2");
});

test("json, xml and sql output", () => {
  const data = json([{ n: 'q"<x>', v: null }, { v: [1, "z"] }]);
  assert.equal(
    run(data, sink("json")).output,
    '[\n  {\n    "n": "q\\"<x>",\n    "v": null\n  },\n  {\n    "n": null,\n    "v": [\n      1,\n      "z"\n    ]\n  }\n]',
  );
  assert.equal(
    run(data, sink("xml")).output,
    '<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n'
      + "  <row>\n    <n>q&quot;&lt;x&gt;</n>\n    <v></v>\n  </row>\n"
      + "  <row>\n    <n></n>\n    <v>[1,&quot;z&quot;]</v>\n  </row>\n</rows>",
  );
  assert.equal(
    run(data, sink("sql")).output,
    'INSERT INTO "rows" ("n", "v") VALUES (\'q"<x>\', NULL);\n'
      + 'INSERT INTO "rows" ("n", "v") VALUES (NULL, \'[1,"z"]\');',
  );
});

test("outputs of an empty result", () => {
  const empty = '<?xml version="1.0" encoding="UTF-8"?>\n<rows>\n</rows>';
  assert.deepEqual(["json", "csv", "xml", "sql"].map((format) => run(json([]), sink(format)).output), ["[]", "", empty, ""]);
  // The schema outlives the rows, so the header stays.
  assert.equal(run(json(MIXED), filter(where("id", "equal", "99")), sink("csv")).output, "id,v");
});

test("csv source: types, quotes, short, long and blank rows", () => {
  const typed = run(csv('id,name,flag,z\n1,"a ""q"", b",true,007\n2,,false,1.50\n3,"x\ny",null,1e3\n'));
  assert.deepEqual(typed.rows, [
    { id: 1, name: 'a "q", b', flag: true, z: "007" },
    { id: 2, name: null, flag: false, z: 1.5 },
    { id: 3, name: "x\ny", flag: null, z: 1000 },
  ]);
  assert.deepEqual(run(csv("id;n\r\n1;Я\r\n", ";")).rows, [{ id: 1, n: "Я" }]);
  assert.deepEqual(run(csv("a,b\n1")).rows, [{ a: 1, b: null }]);
  assert.deepEqual(run(csv("a,b\n1,2,3")).rows, [{ a: 1, b: 2 }]);
  assert.deepEqual(run(csv("a,a\n1,2")).rows, [{ a: 2 }]);
  assert.deepEqual(run(csv("a\n\n1")).rows, [{ a: 1 }]);
  assert.deepEqual(run(csv("a,b")).rows, []);
});

test("list source: separators, quotes and blank lines", () => {
  const list = run(["source.list", { text: "a, 'b,c'\n\nd\"e,\"x\\\"y\"" }]);
  assert.deepEqual(list.rows, [{ value: "a" }, { value: "b,c" }, { value: 'd"e' }, { value: 'x"y' }]);
});

test("schemas merge the fields of all rows", () => {
  const { fields } = run(json([{ a: 1, b: null }, { a: "x" }, { b: 2, c: [1] }, { c: {} }])).node.output_schema;
  assert.deepEqual(fields.map(({ name, kind, present }) => [name, kind, present]), [
    ["a", "mixed", 2], ["b", "number", 2], ["c", "mixed", 2],
  ]);
});

test("the array path and its failures", () => {
  assert.deepEqual(run(json({ a: { "b/c": [{ x: 1 }] } }, "/a/b~1c")).rows, [{ x: 1 }]);
  assert.equal(run(json({ a: 1 }, "/zz")).code, "path_not_found");
  assert.equal(run(json({ a: 1 }, "/a")).code, "source_not_records");
});

test("a broken source names the line and column", () => {
  const failure = (block) => {
    const { code, message } = run(block);
    return [code, message.match(/\((\d+:\d+)\)$/u)?.[1]];
  };
  assert.deepEqual(failure(json("")), ["invalid_source", "1:0"]);
  assert.deepEqual(failure(json("[1")), ["invalid_source", "1:2"]);
  assert.deepEqual(failure(json("[1,\n 2,\n x]")), ["invalid_source", "3:2"]);
  assert.deepEqual(failure(csv('a\n"x')), ["invalid_source", "2:2"]);
  assert.deepEqual(failure(csv("")), ["invalid_source", "1:1"]);
});

test("a bounded preview changes what is shown, never what is computed", () => {
  const rows = Array.from({ length: 250 }, (_, id) => ({ id }));
  const build = (previewLimit) => {
    const request = buildExecutionPlanRequest({
      version: 2, id: "bounded", revision: 1,
      nodes: [
        { id: "source", type: "source.json", position: { x: 0, y: 0 }, config: { text: JSON.stringify(rows) } },
        { id: "out", type: "sink.csv", position: { x: 1, y: 0 }, config: {} },
      ],
      connections: [{ id: "c", from: { nodeId: "source", port: "records" }, to: { nodeId: "out", port: "records" } }],
    }, { previewLimit });
    return JSON.parse(process_request(JSON.stringify(request)));
  };
  const bounded = build(100);
  assert.equal(bounded.nodes.source.preview_truncated, true);
  assert.equal(bounded.nodes.source.stats.output_items, 250);
  assert.equal(bounded.sink_outputs.out, build(undefined).sink_outputs.out);

  const page = JSON.parse(process_request(JSON.stringify({
    action: "preview_dataset", dataset_id: bounded.nodes.source.dataset.dataset_id, offset: 100, limit: 1000,
  })));
  assert.deepEqual([...bounded.nodes.source.preview, ...page.items], rows);
  assert.equal(page.truncated, false);
});

// Known defects of the current engine. The assertions state the wanted result.
test("json output keeps the chosen field order", { todo: "fields come out alphabetically" }, () => {
  const written = run(json('[{"z":1,"id":2,"a":3}]'), sink("json", { fields: ["z", "id", "a"] })).output;
  assert.deepEqual(Object.keys(JSON.parse(written)[0]), ["z", "id", "a"]);
});

test("integers beyond 64 bits keep their digits", { todo: "they are rounded to a float" }, () => {
  const written = run(json('[{"v":123456789012345678901234567890}]'), sink("csv")).output;
  assert.equal(written, "v\n123456789012345678901234567890");
});
