import type { ParsedTsqxDocument } from './transpiler.js';
import type { DependencyGraph, DependencyNode, EditableSpan } from './types.js';

interface MutableNode {
  id: string;
  kind: DependencyNode['kind'];
  symbol?: string;
  line: number;
  span: DependencyNode['span'];
  dependsOn: string[];
  dependents: string[];
  editable: boolean;
  editabilityReason: DependencyNode['editabilityReason'];
  editableSpans: EditableSpan[];
}

export function buildDependencyGraph(doc: ParsedTsqxDocument): DependencyGraph {
  const mutableNodes: MutableNode[] = [];
  const bySymbolLatest = new Map<string, string>();
  const byIdMutable = new Map<string, MutableNode>();

  const registerNode = (node: MutableNode) => {
    mutableNodes.push(node);
    byIdMutable.set(node.id, node);
    if (node.symbol) {
      bySymbolLatest.set(node.symbol, node.id);
    }
  };

  const resolveDeps = (refs: readonly string[]): string[] => {
    const deps: string[] = [];
    const seen = new Set<string>();
    for (const ref of refs) {
      const targetId = bySymbolLatest.get(ref);
      if (targetId && !seen.has(targetId)) {
        seen.add(targetId);
        deps.push(targetId);
      }
    }
    return deps;
  };

  for (const stmt of doc.statements) {
    if (stmt.kind === 'empty') {
      continue;
    }

    if (stmt.kind === 'special') {
      for (const p of stmt.points) {
        registerNode({
          id: p.id,
          kind: 'point',
          symbol: p.asyName,
          line: stmt.line,
          span: p.nameSpan,
          dependsOn: [],
          dependents: [],
          editable: false,
          editabilityReason: 'template-generated',
          editableSpans: [],
        });
      }
      continue;
    }

    if (stmt.kind === 'point') {
      const dependsOn = resolveDeps(stmt.referencedIdentifiers);
      const editableSpans: EditableSpan[] = [];
      let editable = false;
      let editabilityReason: DependencyNode['editabilityReason'] = 'constructed';

      if (stmt.freePoint?.kind === 'coords') {
        editable = true;
        editabilityReason = 'free-coords';
        editableSpans.push({
          id: `${stmt.id}:coords`,
          objectId: stmt.id,
          kind: 'point-coords',
          span: stmt.freePoint.valueSpan,
          currentText: doc.source.slice(stmt.freePoint.valueSpan.startOffset, stmt.freePoint.valueSpan.endOffset),
        });
      } else if (stmt.freePoint?.kind === 'dir') {
        editable = true;
        editabilityReason = 'free-dir';
        editableSpans.push({
          id: `${stmt.id}:dir`,
          objectId: stmt.id,
          kind: 'point-dir-angle',
          span: stmt.freePoint.angleSpan,
          currentText: doc.source.slice(stmt.freePoint.angleSpan.startOffset, stmt.freePoint.angleSpan.endOffset),
        });
      }

      if (stmt.directionSpan) {
        editableSpans.push({
          id: `${stmt.id}:label-dir`,
          objectId: stmt.id,
          kind: 'label-direction',
          span: stmt.directionSpan,
          currentText: doc.source.slice(stmt.directionSpan.startOffset, stmt.directionSpan.endOffset),
        });
      } else if (stmt.label) {
        editableSpans.push({
          id: `${stmt.id}:label-dir-insert`,
          objectId: stmt.id,
          kind: 'label-direction-insert',
          span: {
            line: stmt.line,
            start: stmt.nameSpan.end,
            end: stmt.nameSpan.end,
            startOffset: stmt.nameSpan.endOffset,
            endOffset: stmt.nameSpan.endOffset,
          },
          currentText: '',
        });
      }
      if (stmt.optionSpan) {
        editableSpans.push({
          id: `${stmt.id}:label-opt`,
          objectId: stmt.id,
          kind: 'label-option',
          span: stmt.optionSpan,
          currentText: doc.source.slice(stmt.optionSpan.startOffset, stmt.optionSpan.endOffset),
        });
      }

      registerNode({
        id: stmt.id,
        kind: 'point',
        symbol: stmt.asyName,
        line: stmt.line,
        span: stmt.codeSpan,
        dependsOn,
        dependents: [],
        editable,
        editabilityReason,
        editableSpans,
      });
      continue;
    }

    if (stmt.kind === 'draw') {
      const dependsOn = resolveDeps(stmt.referencedIdentifiers);
      const editableSpans: EditableSpan[] = [];
      if (stmt.fillSpan) {
        editableSpans.push({
          id: `${stmt.id}:fill`,
          objectId: stmt.id,
          kind: 'draw-fill',
          span: stmt.fillSpan,
          currentText: doc.source.slice(stmt.fillSpan.startOffset, stmt.fillSpan.endOffset),
        });
      }
      if (stmt.outlineSpan) {
        editableSpans.push({
          id: `${stmt.id}:outline`,
          objectId: stmt.id,
          kind: 'draw-outline',
          span: stmt.outlineSpan,
          currentText: doc.source.slice(stmt.outlineSpan.startOffset, stmt.outlineSpan.endOffset),
        });
      } else {
        const insertOffset = stmt.codeSpan.endOffset;
        editableSpans.push({
          id: `${stmt.id}:style-insert`,
          objectId: stmt.id,
          kind: 'draw-style-insert',
          span: {
            line: stmt.line,
            start: stmt.codeSpan.end,
            end: stmt.codeSpan.end,
            startOffset: insertOffset,
            endOffset: insertOffset,
          },
          currentText: '',
        });
      }
      registerNode({
        id: stmt.id,
        kind: 'draw',
        line: stmt.line,
        span: stmt.codeSpan,
        dependsOn,
        dependents: [],
        editable: true,
        editabilityReason: 'draw-style',
        editableSpans,
      });
      continue;
    }

    // raw statement
    const dependsOn = resolveDeps(stmt.referencedIdentifiers);
    const kind: DependencyNode['kind'] = stmt.declaredKind === 'pair'
      ? 'point'
      : stmt.declaredKind === 'path'
        ? 'path'
        : stmt.declaredKind === 'real'
          ? 'real'
          : 'raw';
    registerNode({
      id: stmt.id,
      kind,
      symbol: stmt.declaredName,
      line: stmt.line,
      span: stmt.codeSpan,
      dependsOn,
      dependents: [],
      editable: false,
      editabilityReason: 'raw-asymptote',
      editableSpans: [],
    });
  }

  for (const node of mutableNodes) {
    for (const depId of node.dependsOn) {
      const target = byIdMutable.get(depId);
      if (target && !target.dependents.includes(node.id)) {
        target.dependents.push(node.id);
      }
    }
  }

  const byId: Record<string, DependencyNode> = {};
  for (const node of mutableNodes) {
    byId[node.id] = node;
  }
  const bySymbol: Record<string, string> = {};
  for (const [symbol, id] of bySymbolLatest) {
    bySymbol[symbol] = id;
  }

  return { nodes: mutableNodes, byId, bySymbol };
}

export function getTransitiveDependents(graph: DependencyGraph, nodeId: string): string[] {
  const visited = new Set<string>();
  const result: string[] = [];
  const queue: string[] = [...(graph.byId[nodeId]?.dependents ?? [])];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    result.push(current);
    const node = graph.byId[current];
    if (node) {
      for (const next of node.dependents) {
        if (!visited.has(next)) {
          queue.push(next);
        }
      }
    }
  }

  return result;
}
