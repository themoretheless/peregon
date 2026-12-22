import type { ExecutePlanInput, ExecutePlanStep } from "./execute-plan.ts";

export const EXECUTE_PLAN_CACHE_VERSION = "v1" as const;

const CACHE_SALT = `peregon:execute-plan-step:${EXECUTE_PLAN_CACHE_VERSION}`;
const NON_SEMANTIC_KEYS = new Set([
  "cache",
  "cache_key",
  "output",
  "output_schema",
  "position",
  "preview",
  "previewError",
  "previewStats",
  "runtime",
  "stats",
  "title",
]);

export interface CacheKeyStepInput {
  readonly node_type: ExecutePlanStep["node_type"];
  readonly config: object;
  readonly input?: ExecutePlanInput;
}

/**
 * Produces detached JSON-compatible data with lexically sorted object keys.
 * Arrays keep their order because expression order and projected field order
 * are semantic. Non-execution UI/runtime state is omitted recursively.
 */
export const canonicalizeForCache = (value: unknown): unknown => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Cache config contains a non-finite number");
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => item === undefined ? null : canonicalizeForCache(item));
  }
  if (typeof value === "object") {
    const source = value as Readonly<Record<string, unknown>>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (NON_SEMANTIC_KEYS.has(key) || source[key] === undefined) continue;
      result[key] = canonicalizeForCache(source[key]);
    }
    return result;
  }
  throw new TypeError(`Cache config contains unsupported ${typeof value}`);
};

export const stableSerializeForCache = (value: unknown): string =>
  JSON.stringify(canonicalizeForCache(value));

/**
 * FNV-1a over 64 bits, held as two 32-bit halves: a source is hashed in full on
 * every run, and `BigInt` arithmetic per byte costs a visible pause there.
 * The prime is 2^40 + 0x1b3, hence the extra `low << 8` in the high half.
 */
const fnv1a64 = (value: string): string => {
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (const byte of new TextEncoder().encode(value)) {
    const mixed = (low ^ byte) >>> 0;
    const product = mixed * 0x1b3;
    low = product >>> 0;
    high = (Math.imul(high, 0x1b3) + (product - low) / 0x1_0000_0000 + (mixed << 8)) >>> 0;
  }
  return high.toString(16).padStart(8, "0") + low.toString(16).padStart(8, "0");
};

/** Computes an opaque key whose lineage stops at the immediate parent. */
export const computeExecutePlanStepCacheKey = (
  step: CacheKeyStepInput,
  parentCacheKey?: string,
): string => {
  if (step.input && !parentCacheKey) {
    throw new TypeError(`Parent cache key is required for ${step.node_type}`);
  }
  const identity = {
    salt: CACHE_SALT,
    node_type: step.node_type,
    config: step.config,
    input: step.input
      ? { parent_key: parentCacheKey, port: step.input.port }
      : null,
  };
  return `${EXECUTE_PLAN_CACHE_VERSION}-${fnv1a64(stableSerializeForCache(identity))}`;
};
