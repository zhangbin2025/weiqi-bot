import { parseSGF } from '../../domain/sgf';
import type { ISGFNode } from '../../domain/sgf';

/** 小程序使用的标准化题目变化；坐标原点为左上角。 */
export interface MiniAppPuzzleMove {
  color: 'black' | 'white';
  kind: 'play' | 'pass';
  x?: number;
  y?: number;
}

export interface MiniAppPuzzleVariation {
  id: string;
  role: 'correct' | 'incorrect' | 'alternative' | 'unknown';
  moves: MiniAppPuzzleMove[];
}

function values(value: string | string[] | undefined): string[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function leafPaths(root: ISGFNode): ISGFNode[][] {
  const result: ISGFNode[][] = [];
  const visit = (node: ISGFNode, path: ISGFNode[]) => {
    const next = [...path, node];
    if (node.children.length === 0) {
      result.push(next);
      return;
    }
    for (const child of node.children) visit(child, next);
  };
  visit(root, []);
  return result;
}

function roleOf(path: ISGFNode[]): MiniAppPuzzleVariation['role'] {
  const labels = new Set<string>();
  for (const node of path) {
    for (const comment of values(node.properties['C'])) {
      const value = comment.trim();
      if (/^(正解图|正解)/.test(value)) labels.add('correct');
      else if (/^(失败图|失败)/.test(value)) labels.add('incorrect');
      else if (/^(变化图|变化)/.test(value)) labels.add('alternative');
    }
  }
  return labels.size === 1 ? [...labels][0] as MiniAppPuzzleVariation['role'] : 'unknown';
}

/**
 * 从 SGF 树中提取每条根到叶的完整着法路径。
 * 初始摆子节点不计入着法；不会只取主分支。
 */
export function extractPuzzleVariations(sgf: string): MiniAppPuzzleVariation[] {
  const parsed = parseSGF(sgf);
  if (parsed.errors.length) return [];
  const root = parsed.tree;
  if (root.color || root.properties['B'] !== undefined || root.properties['W'] !== undefined) return [];

  const first = root.children[0];
  const firstIsMove = !!first && (first.color !== null
    || first.properties['B'] !== undefined || first.properties['W'] !== undefined);
  const initialNodeCount = first && !firstIsMove ? 2 : 1;
  const paths = leafPaths(root);
  const variations: MiniAppPuzzleVariation[] = [];

  for (const path of paths) {
    const moves: MiniAppPuzzleMove[] = [];
    for (const node of path.slice(initialNodeCount)) {
      if (!node.color) continue;
      const color = node.color === 'B' ? 'black' : 'white';
      const coord = node.coord ?? '';
      if (!coord || coord.toLowerCase() === 'tt') {
        moves.push({ color, kind: 'pass' });
        continue;
      }
      if (!/^[a-s]{2}$/i.test(coord)) continue;
      const x = coord.charCodeAt(0) - 97;
      const y = coord.charCodeAt(1) - 97;
      moves.push({ color, kind: 'play', x, y });
    }
    if (moves.length === 0) continue;
    variations.push({
      id: 'variation-' + String(variations.length + 1).padStart(4, '0'),
      role: roleOf(path),
      moves,
    });
  }
  return variations;
}
