import type {
  FilterCondition,
  FilterMode,
  OutputFormat,
  SourceFormat,
  TransformSuccess,
} from "../engine/types.ts";
import type { GraphDocument, GraphNode } from "../graph-v2/index.ts";
import type { UiFilterExpression } from "../runtime/filter-ui.ts";

export type NodeKind = "source" | "fields" | "condition" | "output";

export interface UiCondition extends FilterCondition {
  id: number;
}

export interface FlowNode {
  id: string;
  kind: NodeKind;
  title: string;
  x: number;
  y: number;
  json?: string;
  sourceFormat?: SourceFormat;
  csvDelimiter?: string;
  csvIncludeHeader?: boolean;
  csvQuoteAll?: boolean;
  selectedPath?: string;
  selectedFields?: string[];
  conditions?: UiCondition[];
  filterMode?: FilterMode;
  filterExpression?: UiFilterExpression;
  delimiter?: string;
  outputFormat?: OutputFormat;
  xmlRoot?: string;
  xmlRow?: string;
  tableName?: string;
  valueTemplate?: string;
  stripOuterQuotes?: boolean;
  output?: string;
  stats?: TransformSuccess | null;
  preview?: string;
  previewStats?: TransformSuccess | null;
  previewError?: string;
  error?: string;
}

export interface FlowEdge {
  id: string;
  from: string;
  to: string;
}

export interface LoadedPipeline {
  title?: string;
  view: { panX: number; panY: number; zoom: number };
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export function normalizePipelineTitle(value: unknown): string {
  if (typeof value !== "string") return "Обработка магазинов";
  const trimmed = value.trim();
  return trimmed || "Обработка магазинов";
}

function graphV2Type(node: FlowNode): string {
  if (node.kind === "source") return `source.${node.sourceFormat ?? "json"}`;
  if (node.kind === "fields") return "transform.project";
  if (node.kind === "condition") return "transform.filter";
  return `sink.${node.outputFormat ?? "flat"}`;
}

export function graphV2OutputPort(node: FlowNode): string {
  if (node.kind === "source") return node.sourceFormat === "list" ? "values" : "records";
  return "matched";
}

export function graphV2InputPort(node: FlowNode): string {
  return node.kind === "output" && node.outputFormat === "template" ? "values" : "records";
}

export function toGraphV2(graphNodes: readonly FlowNode[], graphEdges: readonly FlowEdge[]): GraphDocument {
  return {
    version: 2,
    id: "current-pipeline",
    revision: 1,
    nodes: graphNodes.map((node): GraphNode => ({
      id: node.id,
      type: graphV2Type(node),
      version: 1,
      position: { x: node.x, y: node.y },
      config: {},
    })),
    connections: graphEdges.map((edge) => {
      const source = graphNodes.find((node) => node.id === edge.from);
      const target = graphNodes.find((node) => node.id === edge.to);
      return {
        id: edge.id,
        from: { nodeId: edge.from, port: source ? graphV2OutputPort(source) : "records" },
        to: {
          nodeId: edge.to,
          port: target ? graphV2InputPort(target) : "records",
        },
      };
    }),
  };
}
