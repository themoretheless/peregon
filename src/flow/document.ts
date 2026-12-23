import type { OutputFormat } from "../engine/types.ts";
import type { JsonValue } from "../graph-v2/index.ts";
import { migratePipelineFile } from "../pipeline/migrate.ts";
import { PIPELINE_FORMAT, decodePipelineV2, type PipelineFileV2 } from "../pipeline/model.ts";
import { normalizeFilterExpression } from "../runtime/filter-expression.ts";
import { filterExpressionToUi } from "../runtime/filter-ui.ts";
import {
  normalizePipelineTitle,
  toGraphV2,
  type FlowEdge,
  type FlowNode,
  type LoadedPipeline,
  type NodeKind,
} from "./model.ts";
import { primarySourcePath } from "./source-paths.ts";

function pipelineNodeConfig(
  node: FlowNode,
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
): Record<string, JsonValue> {
  if (node.kind === "source") {
    return {
      title: node.title,
      text: node.json ?? "",
      arrayPath: node.sourceFormat === "list" ? "" : primarySourcePath(node.id, nodes, edges) ?? node.selectedPath ?? "",
      ...(node.sourceFormat === "csv"
        ? { delimiter: node.csvDelimiter ?? ",", includeHeader: true }
        : {}),
    };
  }
  if (node.kind === "fields") {
    return {
      title: node.title,
      fields: node.selectedFields ?? [],
      ...(node.selectedPath ? { selectedPath: node.selectedPath } : {}),
    };
  }
  if (node.kind === "condition") {
    const expression = node.filterExpression ? normalizeFilterExpression(node.filterExpression) : null;
    return {
      title: node.title,
      ...(expression ? { expression } : {}),
    } as unknown as Record<string, JsonValue>;
  }
  return {
    title: node.title,
    format: node.outputFormat ?? "flat",
    delimiter: node.delimiter ?? ", ",
    skipEmpty: true,
    unique: false,
    csvDelimiter: node.csvDelimiter ?? ",",
    csvIncludeHeader: node.csvIncludeHeader !== false,
    csvQuoteAll: node.csvQuoteAll === true,
    xmlRoot: node.xmlRoot ?? "rows",
    xmlRow: node.xmlRow ?? "row",
    tableName: node.tableName ?? "result",
    valueTemplate: node.valueTemplate ?? "{value}",
    stripOuterQuotes: node.stripOuterQuotes !== false,
  };
}

function sanitizePersistedNode(node: FlowNode): FlowNode {
  const {
    output: _output,
    stats: _stats,
    preview: _preview,
    previewStats: _previewStats,
    previewError: _previewError,
    error: _error,
    ...rest
  } = node;
  return rest as FlowNode;
}

export interface PipelineState extends LoadedPipeline {
  title: string;
  selectedNodeId?: string;
}

/** The shareable file format: Graph v2 with typed node configs. */
export function createPipelineV2({ title, view, nodes, edges, selectedNodeId }: PipelineState): PipelineFileV2 {
  const graph = toGraphV2(nodes, edges);
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  return {
    format: PIPELINE_FORMAT,
    version: 2,
    savedAt: new Date().toISOString(),
    metadata: { name: normalizePipelineTitle(title) },
    view: {
      x: view.panX,
      y: view.panY,
      zoom: view.zoom,
      ...(selectedNodeId ? { selectedNodeIds: [selectedNodeId] } : {}),
    },
    graph: {
      ...graph,
      nodes: graph.nodes.map((graphNode) => {
        const node = nodesById.get(graphNode.id);
        return { ...graphNode, config: node ? pipelineNodeConfig(node, nodes, edges) : {} };
      }),
    },
  };
}

/** The auto-save snapshot, without results that the next run recomputes. */
export function createStoredPipeline({ title, view, nodes, edges }: PipelineState) {
  return {
    version: 1,
    title: normalizePipelineTitle(title),
    view,
    nodes: nodes.map(sanitizePersistedNode),
    edges,
  };
}

function isValidStoredPipeline(value: unknown): value is LoadedPipeline {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1) return false;
  if (typeof candidate.title !== "undefined" && typeof candidate.title !== "string") return false;
  if (!candidate.view || typeof candidate.view !== "object" || Array.isArray(candidate.view)) return false;
  const view = candidate.view as Record<string, unknown>;
  if (typeof view.panX !== "number" || typeof view.panY !== "number" || typeof view.zoom !== "number"
    || !Number.isFinite(view.panX) || !Number.isFinite(view.panY) || !Number.isFinite(view.zoom)) return false;
  if (!Array.isArray(candidate.nodes) || !Array.isArray(candidate.edges)) return false;
  const validNodeKinds = new Set(["source", "fields", "condition", "output"]);
  return candidate.nodes.every((node) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return false;
    const candidateNode = node as Record<string, unknown>;
    if (candidateNode.selectedPath !== undefined && typeof candidateNode.selectedPath !== "string") return false;
    if (candidateNode.selectedFields !== undefined && (!Array.isArray(candidateNode.selectedFields) || !candidateNode.selectedFields.every((field) => typeof field === "string"))) return false;
    if (candidateNode.conditions !== undefined && !Array.isArray(candidateNode.conditions)) return false;
    if (candidateNode.filterExpression !== undefined && (!candidateNode.filterExpression || typeof candidateNode.filterExpression !== "object" || Array.isArray(candidateNode.filterExpression))) return false;
    return typeof candidateNode.id === "string"
      && typeof candidateNode.kind === "string"
      && validNodeKinds.has(candidateNode.kind as string)
      && typeof candidateNode.title === "string"
      && typeof candidateNode.x === "number"
      && typeof candidateNode.y === "number"
      && Number.isFinite(candidateNode.x)
      && Number.isFinite(candidateNode.y);
  }) && candidate.edges.every((edge) => {
    if (!edge || typeof edge !== "object" || Array.isArray(edge)) return false;
    const candidateEdge = edge as Record<string, unknown>;
    return typeof candidateEdge.id === "string"
      && typeof candidateEdge.from === "string"
      && typeof candidateEdge.to === "string";
  });
}

/** Returns null for anything that is not a complete auto-save snapshot. */
export function parseStoredPipeline(raw: string): LoadedPipeline | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isValidStoredPipeline(parsed)) return null;
    const { title, view, nodes, edges } = parsed;
    return {
      title: normalizePipelineTitle(title),
      view: { panX: view.panX, panY: view.panY, zoom: view.zoom },
      nodes,
      edges,
    };
  } catch {
    return null;
  }
}

function sourcePathForGraphNode(pipeline: PipelineFileV2, nodeId: string) {
  const visited = new Set<string>();
  let current = nodeId;
  while (!visited.has(current)) {
    visited.add(current);
    const incoming = pipeline.graph.connections.find((connection) => connection.to.nodeId === current);
    if (!incoming) return "";
    const parent = pipeline.graph.nodes.find((node) => node.id === incoming.from.nodeId);
    if (!parent) return "";
    if (parent.type.startsWith("source.")) {
      return typeof parent.config.arrayPath === "string" ? parent.config.arrayPath : "";
    }
    current = parent.id;
  }
  return "";
}

export function parsePipelineFile(value: unknown): LoadedPipeline {
  const rawVersion = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>).version
    : undefined;
  const pipeline = migratePipelineFile(rawVersion === 2 ? decodePipelineV2(value) : value);
  const title = typeof (pipeline as { metadata?: { name?: unknown } }).metadata?.name === "string"
    ? (pipeline as { metadata?: { name?: string } }).metadata?.name
    : undefined;
  const importedNodes: FlowNode[] = pipeline.graph.nodes.map((graphNode): FlowNode => {
    const config = graphNode.config;
    const kind: NodeKind = graphNode.type.startsWith("source.")
      ? "source"
      : graphNode.type === "transform.project"
        ? "fields"
        : graphNode.type === "transform.filter"
          ? "condition"
          : "output";
    const imported: FlowNode = {
      id: graphNode.id,
      kind,
      title: typeof config.title === "string" ? config.title : graphNode.type,
      x: graphNode.position.x,
      y: graphNode.position.y,
    };
    if (kind === "source") {
      imported.sourceFormat = graphNode.type === "source.csv"
        ? "csv"
        : graphNode.type === "source.list" ? "list" : "json";
      imported.json = typeof config.text === "string" ? config.text : "";
      imported.csvDelimiter = typeof config.delimiter === "string" ? config.delimiter : ",";
      imported.selectedPath = typeof config.arrayPath === "string" ? config.arrayPath : "";
    } else if (kind === "fields") {
      imported.selectedFields = Array.isArray(config.fields)
        ? config.fields.filter((field): field is string => typeof field === "string")
        : [];
      imported.selectedPath = typeof config.selectedPath === "string"
        ? config.selectedPath
        : sourcePathForGraphNode(pipeline, graphNode.id);
    } else if (kind === "condition") {
      const expression = normalizeFilterExpression(config.expression);
      imported.filterExpression = expression ? filterExpressionToUi(expression) : undefined;
      imported.filterMode = "all";
      imported.conditions = [];
    } else {
      const format = graphNode.type.slice("sink.".length);
      imported.outputFormat = ["flat", "template", "json", "csv", "xml", "sql"].includes(format)
        ? format as OutputFormat
        : "flat";
      imported.delimiter = typeof config.delimiter === "string" ? config.delimiter : ", ";
      imported.csvDelimiter = typeof config.csvDelimiter === "string" ? config.csvDelimiter : ",";
      imported.csvIncludeHeader = config.csvIncludeHeader !== false;
      imported.csvQuoteAll = config.csvQuoteAll === true;
      imported.xmlRoot = typeof config.xmlRoot === "string" ? config.xmlRoot : "rows";
      imported.xmlRow = typeof config.xmlRow === "string" ? config.xmlRow : "row";
      imported.tableName = typeof config.tableName === "string" ? config.tableName : "result";
      imported.valueTemplate = typeof config.valueTemplate === "string"
        ? config.valueTemplate
        : imported.outputFormat === "template" ? "0x{value}" : "{value}";
      imported.stripOuterQuotes = config.stripOuterQuotes !== false;
      imported.output = "";
      imported.stats = null;
    }
    return imported;
  });
  return {
    title,
    view: { panX: pipeline.view.x, panY: pipeline.view.y, zoom: pipeline.view.zoom },
    nodes: importedNodes,
    edges: pipeline.graph.connections.map((connection) => ({
      id: connection.id,
      from: connection.from.nodeId,
      to: connection.to.nodeId,
    })),
  };
}
