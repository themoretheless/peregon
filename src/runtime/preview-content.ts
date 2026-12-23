import type { JsonValue } from "../graph-v2/model.ts";

interface PreviewRows {
  readonly preview: readonly JsonValue[];
  /** The rows as the engine wrote them, with every digit of long numbers. */
  readonly preview_text?: string;
}

// The same result is rendered by both the node card and the inspector within one
// run. Serialize each row array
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
  return result?.preview_text ?? memoized(asRecords, result, (value) => JSON.stringify(value.preview, null, 2));
}

/** Puts the text of the next page after the text already shown. */
export function appendPreviewText(shown: string | undefined, page: string | undefined): string | undefined {
  if (shown === undefined || page === undefined) return undefined;
  if (shown === "[]") return page;
  if (page === "[]") return shown;
  // Both are pretty arrays: "[\n" + rows + "\n]".
  return `${shown.slice(0, -2)},\n${page.slice(2)}`;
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
