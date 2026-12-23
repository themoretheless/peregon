import assert from "node:assert/strict";
import test from "node:test";

import { createLatestRunner, editPause } from "../src/runtime/latest-runner.ts";

test("requests during a run collapse into one more run", async () => {
  const finish = [];
  const run = createLatestRunner(() => new Promise((resolve) => finish.push(resolve)));
  const done = run();
  run();
  run();
  assert.equal(finish.length, 1);
  finish[0]();
  await new Promise(setImmediate);
  assert.equal(finish.length, 2);
  finish[1]();
  await done;
  assert.equal(finish.length, 2);
});

test("a failed run does not block the next one", async () => {
  let runs = 0;
  const run = createLatestRunner(async () => {
    runs += 1;
    if (runs === 1) throw new Error("boom");
  });
  await assert.rejects(run(), /boom/u);
  await run();
  assert.equal(runs, 2);
});

test("the pause follows the previous run within bounds", () => {
  assert.equal(editPause(0), 80);
  assert.equal(editPause(200), 200);
  assert.equal(editPause(5_000), 480);
});
