import type { FilterOperator, OutputFormat, SourceFormat } from "../engine/types.ts";
import { createUiFilterGroup } from "../runtime/filter-ui.ts";
import type { FlowNode, LoadedPipeline, NodeKind } from "./model.ts";

export interface BlockDefinition {
  key: string;
  kind: NodeKind;
  format?: SourceFormat;
  outputFormat?: OutputFormat;
  label: string;
  eyebrow: string;
  icon: string;
  color: string;
  keywords: string;
}

export const SAMPLE_JSON = `{
  "stores": [
    {
      "id": "A-101",
      "name": "Москва 4-10",
      "locality": "Москва",
      "state": 1
    },
    {
      "id": "B-204",
      "name": "Белгород-2",
      "locality": "Белгород",
      "state": 1
    },
    {
      "id": "K-307",
      "name": "Курск-1",
      "locality": "Курск",
      "state": 0
    }
  ]
}`;

export const SAMPLE_CSV = `id,name,locality,state
A-101,Москва 4-10,Москва,1
B-204,Белгород-2,Белгород,1
K-307,Курск-1,Курск,0`;

export const SAMPLE_LIST = `"000D3A23B0DC80D811E68F98E099F565",
"000D3A22FA54A81611EB145B4F1E2FEB",
"000D3A21DA51A81211E9DC4536C21386"`;

export const NODE_META: Record<NodeKind, { label: string; eyebrow: string; icon: string; color: string }> = {
  source: { label: "Данные", eyebrow: "Источник", icon: "{ }", color: "#6557d9" },
  fields: { label: "Поля", eyebrow: "Проекция", icon: "⌗", color: "#367fbb" },
  condition: { label: "Условие", eyebrow: "Фильтрация", icon: "ƒ", color: "#159288" },
  output: { label: "Результат", eyebrow: "Выход", icon: "→", color: "#d06a35" },
};

export const LIBRARY_BLOCKS: BlockDefinition[] = [
  { key: "json", kind: "source", format: "json", label: "JSON", eyebrow: "Источник", icon: "{ }", color: "#6557d9", keywords: "json данные источник" },
  { key: "csv", kind: "source", format: "csv", label: "CSV", eyebrow: "Источник", icon: "CSV", color: "#8b5fbf", keywords: "csv таблица данные источник" },
  { key: "list", kind: "source", format: "list", label: "Список", eyebrow: "Источник", icon: "≡", color: "#8b5fbf", keywords: "список строки текст без json значения" },
  { key: "fields", kind: "fields", label: "Поля", eyebrow: "Проекция", icon: "⌗", color: "#367fbb", keywords: "поля выбрать оставить проекция" },
  { key: "condition", kind: "condition", label: "Условие", eyebrow: "Фильтрация", icon: "ƒ", color: "#159288", keywords: "условие фильтр отбор where" },
  { key: "flat", kind: "output", outputFormat: "flat", label: "Плоский список", eyebrow: "Выход", icon: "→", color: "#d06a35", keywords: "текст строка список через запятую" },
  { key: "template-output", kind: "output", outputFormat: "template", label: "По шаблону", eyebrow: "Преобразование", icon: "{x}", color: "#d06a35", keywords: "шаблон префикс суффикс 0x преобразовать перегон" },
  { key: "json-output", kind: "output", outputFormat: "json", label: "JSON", eyebrow: "Выход", icon: "{ }", color: "#d06a35", keywords: "json результат экспорт выход" },
  { key: "csv-output", kind: "output", outputFormat: "csv", label: "CSV конвертер", eyebrow: "Конвертация", icon: "CSV", color: "#d06a35", keywords: "json в csv конвертация таблица результат экспорт выход" },
  { key: "xml-output", kind: "output", outputFormat: "xml", label: "XML конвертер", eyebrow: "Конвертация", icon: "XML", color: "#b75a73", keywords: "json в xml конвертация разметка результат экспорт выход" },
  { key: "sql-output", kind: "output", outputFormat: "sql", label: "SQL INSERT", eyebrow: "Выход", icon: "SQL", color: "#d06a35", keywords: "sql insert база запрос результат экспорт" },
];

export const FILTER_OPERATORS: Array<{ value: FilterOperator; label: string }> = [
  { value: "equal", label: "равно" },
  { value: "not_equal", label: "не равно" },
  { value: "greater_than", label: "больше" },
  { value: "greater_or_equal", label: "не меньше" },
  { value: "less_than", label: "меньше" },
  { value: "less_or_equal", label: "не больше" },
  { value: "contains", label: "содержит" },
  { value: "starts_with", label: "начинается с" },
  { value: "ends_with", label: "заканчивается на" },
  { value: "exists", label: "существует" },
  { value: "not_exists", label: "отсутствует" },
];

function createPresetPipeline(title: string, sourceFormat: SourceFormat, sourceText: string, outputFormat: OutputFormat): LoadedPipeline {
  return {
    title,
    view: { panX: 0, panY: 0, zoom: 0.8 },
    nodes: [
      {
        id: "source-1",
        kind: "source",
        title: sourceFormat === "csv" ? "CSV-данные" : sourceFormat === "list" ? "Список" : "Данные магазинов",
        x: 80,
        y: 190,
        json: sourceText,
        sourceFormat,
        csvDelimiter: ",",
      },
      {
        id: "fields-1",
        kind: "fields",
        title: "Выбрать поля",
        x: 865,
        y: 135,
        selectedPath: "/stores",
        selectedFields: ["name"],
      },
      {
        id: "condition-1",
        kind: "condition",
        title: "Только активные",
        x: 480,
        y: 115,
        filterMode: "all",
        conditions: [{ id: 1, field: "state", operator: "equal", value: "1" }],
        filterExpression: createUiFilterGroup("and", "state"),
      },
      {
        id: "output-1",
        kind: "output",
        title: outputFormat === "json" ? "JSON результат" : "Плоский список",
        x: 1280,
        y: 180,
        delimiter: ", ",
        csvDelimiter: ",",
        csvIncludeHeader: true,
        csvQuoteAll: false,
        outputFormat,
        xmlRoot: "rows",
        xmlRow: "row",
        tableName: "stores",
        output: "",
        stats: null,
      },
    ],
    edges: [
      { id: "edge-1", from: "source-1", to: "condition-1" },
      { id: "edge-2", from: "condition-1", to: "fields-1" },
      { id: "edge-3", from: "fields-1", to: "output-1" },
    ],
  };
}

function createEmptyPipeline(title: string): LoadedPipeline {
  return {
    title,
    view: { panX: 0, panY: 0, zoom: 0.8 },
    nodes: [{
      id: "source-1",
      kind: "source",
      title: "Новые данные",
      x: 80,
      y: 190,
      json: "[]",
      sourceFormat: "json",
      csvDelimiter: ",",
    }],
    edges: [],
  };
}

export const PIPELINE_PRESETS = [
  {
    id: "stores",
    title: "Магазины",
    description: "JSON + фильтр + плоский список",
    build: () => createPresetPipeline("Обработка магазинов", "json", SAMPLE_JSON, "flat"),
  },
  {
    id: "csv-active",
    title: "CSV активных",
    description: "CSV + поля + JSON-выход",
    build: () => createPresetPipeline("CSV активных", "csv", SAMPLE_CSV, "json"),
  },
  {
    id: "blank",
    title: "Пустой холст",
    description: "Начать с нуля",
    build: () => createEmptyPipeline("Пустой холст"),
  },
];

export function compatibleBlocks(node: FlowNode) {
  if (node.kind === "source" && node.sourceFormat === "list") {
    return LIBRARY_BLOCKS.filter((block) => block.key === "template-output");
  }
  const allowedKeys = node.kind === "source"
    ? ["fields", "flat", "template-output", "json-output", "csv-output", "xml-output", "sql-output"]
    : node.kind === "fields" || node.kind === "condition"
      ? ["condition", "flat", "template-output", "json-output", "csv-output", "xml-output", "sql-output"]
      : [];
  return LIBRARY_BLOCKS.filter((block) => allowedKeys.includes(block.key));
}

export function searchBlocks(node: FlowNode, search: string) {
  const query = search.trim().toLocaleLowerCase("ru");
  const blocks = compatibleBlocks(node);
  if (!query) return blocks;
  const stopWords = new Set(["хочу", "нужно", "надо", "добавить", "добавь", "блок", "сделать", "получить", "вывести", "создать", "после", "для", "через"]);
  const tokens = query.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 1 && !stopWords.has(token));
  if (!tokens.length) return blocks;
  return blocks.filter((block) => {
    const searchable = `${block.label} ${block.eyebrow} ${block.keywords}`.toLocaleLowerCase("ru");
    return tokens.every((token) => searchable.includes(token) || searchable.includes(token.slice(0, 5)));
  });
}
