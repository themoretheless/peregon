<script setup lang="ts">
import { computed, ref } from "vue";
import { useCopyText, type FullText } from "./copy-text.ts";
import { countLines, gutterText } from "./json-code-editor-policy.ts";

const props = defineProps<{
  value: string;
  /** The value is only the beginning of the data. */
  partial?: boolean;
  /** Loads the whole text for copying; without it a partial value copies as shown. */
  fullText?: FullText;
  label: string;
}>();

const content = ref<HTMLElement | null>(null);
const gutter = ref<HTMLElement | null>(null);
const { copy, copyLabel, copyTitle } = useCopyText(() => props.value, props);

const lineCount = computed(() => countLines(props.value));
const lineNumbers = computed(() => gutterText(lineCount.value));

function syncScroll() {
  if (content.value && gutter.value) gutter.value.scrollTop = content.value.scrollTop;
}

</script>

<template>
  <div class="plain-text-viewer node-result-output">
    <div class="plain-text-toolbar">
      <span>Текст · {{ lineCount }} строк</span>
      <button
        type="button"
        :title="copyTitle"
        @pointerdown.stop
        @click.stop="copy"
      >{{ copyLabel }}</button>
    </div>
    <pre ref="gutter" class="plain-text-gutter" aria-hidden="true">{{ lineNumbers }}</pre>
    <pre
      ref="content"
      class="plain-text-content"
      :aria-label="label"
      tabindex="0"
      @scroll="syncScroll"
    >{{ value }}</pre>
  </div>
</template>
