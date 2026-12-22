import assert from "node:assert/strict";
import test from "node:test";

import { createSnapshotWriter } from "../src/pipeline/storage.ts";

const quotaStorage = (limit) => {
  const entries = new Map();
  return {
    entries,
    setItem(key, value) {
      if (value.length > limit) throw new DOMException("full", "QuotaExceededError");
      entries.set(key, value);
    },
  };
};

test("a snapshot that does not fit keeps the previously saved one", () => {
  const storage = quotaStorage(40);
  let failures = 0;
  const writer = createSnapshotWriter(() => storage, "pipeline", () => { failures += 1; });

  writer.save({ title: "small" });
  writer.save({ title: "x".repeat(100) });

  assert.deepEqual(JSON.parse(storage.entries.get("pipeline")), { title: "small" });
  assert.equal(failures, 1);
});

test("a failure is reported once per streak", () => {
  const storage = quotaStorage(40);
  let failures = 0;
  const writer = createSnapshotWriter(() => storage, "pipeline", () => { failures += 1; });
  const large = { title: "x".repeat(100) };

  writer.save(large);
  writer.save(large);
  assert.equal(failures, 1);

  writer.save({ title: "small" });
  writer.save(large);
  assert.equal(failures, 2);
});

test("storage that cannot even be accessed is reported, not thrown", () => {
  let failures = 0;
  const writer = createSnapshotWriter(
    () => { throw new DOMException("denied", "SecurityError"); },
    "pipeline",
    () => { failures += 1; },
  );

  assert.doesNotThrow(() => writer.save({}));
  assert.equal(failures, 1);
});
