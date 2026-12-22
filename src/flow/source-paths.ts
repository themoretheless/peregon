import type { FlowEdge, FlowNode } from "./model.ts";

type PathNode = Pick<FlowNode, "id" | "kind" | "selectedPath">;
type Link = Pick<FlowEdge, "id" | "from" | "to">;

export interface SplitGraph<N, E> {
  readonly nodes: N[];
  readonly edges: E[];
  /** The step that feeds a node: its upstream block, or a copy of that block. */
  readonly inputStepByNodeId: ReadonlyMap<string, string>;
}

/**
 * Lists the arrays each block above a "Поля" block has to be run for, in canvas
 * order. A "Поля" block chooses the array for everything between it and the
 * source; blocks after it work on its output and choose nothing.
 */
function demandedPaths(nodes: readonly PathNode[], edges: readonly Link[]): Map<string, string[]> {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const parentById = new Map(edges.map((edge) => [edge.to, edge.from]));
  const pathsById = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.kind !== "fields" || node.selectedPath === undefined) continue;
    const chain: string[] = [];
    let current = parentById.get(node.id);
    while (current !== undefined && !chain.includes(current)) {
      // A projection further up already chose the array for this branch.
      if (nodesById.get(current)?.kind === "fields") {
        chain.length = 0;
        break;
      }
      chain.push(current);
      current = parentById.get(current);
    }
    for (const id of chain) {
      const paths = pathsById.get(id) ?? [];
      if (!paths.includes(node.selectedPath)) paths.push(node.selectedPath);
      pathsById.set(id, paths);
    }
  }
  return pathsById;
}

/** The array a source reads under its own id; other arrays run as copies. */
export function primarySourcePath(
  sourceId: string,
  nodes: readonly PathNode[],
  edges: readonly Link[],
): string | undefined {
  return demandedPaths(nodes, edges).get(sourceId)?.[0];
}

/**
 * A source step reads exactly one array, so when branches of one source select
 * different arrays, the shared blocks are copied once per extra array. The
 * first array keeps the original ids, which leaves ordinary graphs unchanged.
 */
export function splitBySourcePath<N extends PathNode, E extends Link>(
  nodes: readonly N[],
  edges: readonly E[],
  fallbackPath: (sourceId: string) => string,
): SplitGraph<N, E> {
  const pathsById = demandedPaths(nodes, edges);
  const takenIds = new Set(nodes.map((node) => node.id));
  const stepIds = new Map<string, string>();
  const stepId = (nodeId: string, path: string | undefined): string => {
    const paths = pathsById.get(nodeId);
    if (path === undefined || !paths || paths[0] === path || !paths.includes(path)) return nodeId;
    const key = JSON.stringify([nodeId, path]);
    let id = stepIds.get(key);
    if (id === undefined) {
      for (let copy = paths.indexOf(path) + 1; id === undefined || takenIds.has(id); copy += 1) {
        id = `${nodeId}#${copy}`;
      }
      takenIds.add(id);
      stepIds.set(key, id);
    }
    return id;
  };

  const incoming = new Map(edges.map((edge) => [edge.to, edge]));
  const result: { nodes: N[]; edges: E[] } = { nodes: [], edges: [] };
  const inputStepByNodeId = new Map<string, string>();
  for (const node of nodes) {
    const edge = incoming.get(node.id);
    const paths: readonly (string | undefined)[] = pathsById.get(node.id) ?? [undefined];
    for (const path of paths) {
      const id = stepId(node.id, path);
      result.nodes.push({
        ...node,
        id,
        ...(node.kind === "source" ? { selectedPath: path ?? fallbackPath(node.id) } : {}),
      });
      if (!edge) continue;
      const from = stepId(edge.from, node.kind === "fields" ? node.selectedPath : path);
      result.edges.push({ ...edge, id: id === node.id ? edge.id : `${edge.id}#${id}`, from, to: id });
      if (id === node.id) inputStepByNodeId.set(node.id, from);
    }
  }
  return { ...result, inputStepByNodeId };
}
