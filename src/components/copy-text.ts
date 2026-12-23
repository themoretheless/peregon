import { computed, onScopeDispose, ref } from "vue";

/** Loads the complete text when the shown one is only its beginning. */
export type FullText = () => Promise<string>;

type CopyState = "idle" | "copied" | "failed";

const STATE_MS = 1400;

async function writeClipboard(text: string | Promise<string>) {
  if (typeof text !== "string" && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    // Safari allows the write only while the click is being handled, so the
    // clipboard gets the promise instead of waiting for the text first.
    const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return;
  }
  const value = await text;
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const fallback = document.createElement("textarea");
  fallback.value = value;
  fallback.style.position = "fixed";
  fallback.style.opacity = "0";
  document.body.append(fallback);
  fallback.select();
  const done = document.execCommand("copy");
  fallback.remove();
  if (!done) throw new Error("Буфер обмена недоступен");
}

/** The copy button of a text view: its label, its hint and what it does. */
export function useCopyText(
  shownText: () => string,
  source: { readonly partial?: boolean; readonly fullText?: FullText },
) {
  const state = ref<CopyState>("idle");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onlyShown = () => Boolean(source.partial && !source.fullText);

  async function copy() {
    clearTimeout(timer);
    try {
      await writeClipboard(source.fullText ? source.fullText() : shownText());
      state.value = "copied";
    } catch {
      state.value = "failed";
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.value = "idle";
    }, STATE_MS);
  }

  onScopeDispose(() => clearTimeout(timer));

  return {
    copy,
    copyLabel: computed(() => {
      if (state.value === "copied") return "Скопировано";
      if (state.value === "failed") return "Не скопировано";
      return onlyShown() ? "Копировать показанное" : "Копировать всё";
    }),
    copyTitle: computed(() => onlyShown() ? "Копировать показанные строки" : "Копировать весь текст"),
  };
}
