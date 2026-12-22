import type { JsonValue } from "../graph-v2/model.ts";

interface PreviewRows {
  readonly preview: readonly JsonValue[];
}

// A node preview holds every row, and the same result is rendered by both the
// node card and the inspector within one run. Serialize each row array
// once per rendering and let the text fall out of the map with the rows. Keying
// by the array also covers rows loaded on demand from a retained dataset. The
// two renderings keep separate maps so one can never answer with the other's
// text.
const asRecords = new WeakMap<readonly JsonValue[], string>();
const asValues = new WeakMap<readonly JsonValue[], string>();

function memoized(
  cache: WeakMap<readonly JsonValue[], string>,
  result: PreviewRows | undefined,
  render: (result: PreviewRows) => string,
): string {
  if (!result) return "";

  const cached = cache.get(result.preview);
  if (cached !== undefined) return cached;

  const text = render(result);
  cache.set(result.preview, text);
  return text;
}

/** Renders a record preview the way the node card and the inspector show it. */
export function previewContent(result: PreviewRows | undefined): string {
  return memoized(asRecords, result, (value) => JSON.stringify(value.preview, null, 2));
}

/**
 * Renders a value-vector preview as plain lines. Rows carrying no string value
 * are dropped rather than shown as `undefined`.
 */
export function listPreviewContent(result: PreviewRows | undefined): string {
  return memoized(asValues, result, (value) => value.preview.flatMap((item) => {
    if (typeof item === "string") return [item];
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const nested = (item as Readonly<Record<string, unknown>>).value;
    return typeof nested === "string" ? [nested] : [];
  }).join("\n"));
}
