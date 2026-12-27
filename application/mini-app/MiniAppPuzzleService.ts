import { parseSGF } from '../../domain/sgf';
import { extractPuzzleVariations } from './MiniAppPuzzleVariations';
import { WebBoard } from '../../presentation/adapters/web/components/Board';
import type { GameService } from '../../services/game/GameService';
import {
  PUZZLE_FILTER_TYPES,
  buildPuzzleKeyword,
  evaluateFilter,
  splitPuzzleTags,
} from '../../services/game/providers/library/puzzleFilter';
import type {
  MiniAppPuzzleRandomOptions,
  MiniAppPuzzleResult,
  MiniAppPuzzleStone,
} from './MiniAppTypes';

type SetupNode = { properties: Record<string, string | string[]>; color: string | null };

function propertyValues(value: string | string[] | undefined): string[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}

function expandSgfPoint(value: string, size: number): Array<{ x: number; y: number }> {
  const match = value.match(/^([a-s]{2})(?::([a-s]{2}))?$/i);
  if (!match) return [];
  const start = { x: match[1]!.charCodeAt(0) - 97, y: match[1]!.charCodeAt(1) - 97 };
  const end = match[2]
    ? { x: match[2].charCodeAt(0) - 97, y: match[2].charCodeAt(1) - 97 }
    : start;
  const points: Array<{ x: number; y: number }> = [];
  for (let y = Math.min(start.y, end.y); y <= Math.max(start.y, end.y); y++) {
    for (let x = Math.min(start.x, end.x); x <= Math.max(start.x, end.x); x++) {
      if (x >= 0 && x < size && y >= 0 && y < size) points.push({ x, y });
    }
  }
  return points;
}

/** 只从 SGF 根节点及首个非着法节点提取摆子；绝不沿主分支读取着法。 */
export function extractInitialPuzzlePosition(sgf: string): Pick<MiniAppPuzzleResult, 'boardSize' | 'nextPlayer' | 'stones'> | null {
  const parsed = parseSGF(sgf);
  if (parsed.errors.length) return null;
  const root = parsed.tree;
  const first = root.children[0];
  if (root.color || root.properties['B'] !== undefined || root.properties['W'] !== undefined) return null;
  // 首个子节点若已是着法节点，只读取根节点摆子；绝不把该着法节点的属性带入局面。
  const firstIsMove = !!first && (first.color !== null
    || first.properties['B'] !== undefined || first.properties['W'] !== undefined);
  const setupFirst = first && !firstIsMove ? first : undefined;
  const nodes: SetupNode[] = [root, ...(setupFirst ? [setupFirst] : [])];

  const sizeValue = propertyValues(root.properties['SZ'] ?? setupFirst?.properties['SZ'])[0] ?? '19';
  const boardSize = Number(sizeValue);
  if (boardSize !== 9 && boardSize !== 13 && boardSize !== 19) return null;

  const stones = new Map<string, MiniAppPuzzleStone>();
  for (const node of nodes) {
    for (const [key, color] of [['AB', 'black'], ['AW', 'white']] as const) {
      for (const raw of propertyValues(node.properties[key])) {
        for (const point of expandSgfPoint(raw, boardSize)) {
          const id = point.x + ',' + point.y;
          const previous = stones.get(id);
          if (previous && previous.color !== color) return null;
          stones.set(id, { ...point, color });
        }
      }
    }
    for (const raw of propertyValues(node.properties['AE'])) {
      for (const point of expandSgfPoint(raw, boardSize)) stones.delete(point.x + ',' + point.y);
    }
  }
  if (stones.size === 0) return null;

  const playerValue = propertyValues(root.properties['PL'] ?? setupFirst?.properties['PL'])[0];
  const handicap = Number(propertyValues(root.properties['HA'] ?? setupFirst?.properties['HA'])[0] ?? '0');
  const firstMove = firstIsMove ? first : setupFirst?.children[0];
  const nextPlayer = playerValue === 'W' || (!playerValue && handicap > 0)
    ? 'white'
    : playerValue === 'B'
      ? 'black'
      : firstMove?.color === 'W' ? 'white' : 'black';
  return { boardSize, nextPlayer, stones: [...stones.values()].sort((a, b) => a.y - b.y || a.x - b.x) };
}

export class MiniAppPuzzleService {
  constructor(private readonly gameService: GameService) {}

  async random(options: MiniAppPuzzleRandomOptions = {}): Promise<MiniAppPuzzleResult> {
    const type = options.type?.trim() ?? '';
    const difficulty = options.difficulty?.trim().toUpperCase() ?? '';
    if (type && !PUZZLE_FILTER_TYPES.some(item => item.value === type)) throw new Error('题型筛选值无效');
    if (difficulty && !/^\d+[KD]\+?$/.test(difficulty)) throw new Error('难度筛选值无效');

    const keyword = buildPuzzleKeyword(type ? [type] : [], difficulty ? [difficulty] : []);
    const items = await this.gameService.listLibraryGameItems('life-and-death');
    const candidates = items.filter(item => !keyword || evaluateFilter(keyword, splitPuzzleTags(item.subtitle)));
    if (candidates.length === 0) throw new Error('没有找到符合条件的题目');

    const start = Math.floor(Math.random() * candidates.length);
    for (let offset = 0; offset < candidates.length; offset++) {
      const item = candidates[(start + offset) % candidates.length]!;
      const fetched = await this.gameService.fetch(item.url);
      if (!fetched.success || !fetched.sgfContent) continue;
      const position = extractInitialPuzzlePosition(fetched.sgfContent);
      if (!position) continue;
      const variations = extractPuzzleVariations(fetched.sgfContent);
      if (variations.length === 0) continue;
      const sourceId = item.url.match(/^lib:\/\/life-and-death\/([0-9a-f]{32})$/i)?.[1];
      if (!sourceId) continue;
      const tags = splitPuzzleTags(item.subtitle);
      return {
        problemId: 'wqbot-' + sourceId,
        sourceReference: item.url,
        title: item.title,
        puzzleType: tags.type.replace(/题$/, ''),
        difficulty: tags.difficulty,
        date: item.date,
        ...position,
        variations,
        imageDataUrl: await this.renderBoard(position.boardSize, position.stones),
      };
    }
    throw new Error('暂时无法读取符合条件的题目，请更换筛选条件重试');
  }

  async render(position: Pick<MiniAppPuzzleResult, 'boardSize' | 'stones'>): Promise<string> {
    const size = position?.boardSize;
    if (size !== 9 && size !== 13 && size !== 19) throw new Error('棋盘尺寸无效');
    if (!Array.isArray(position.stones) || position.stones.some(stone =>
      !Number.isInteger(stone.x) || !Number.isInteger(stone.y)
      || stone.x < 0 || stone.x >= size || stone.y < 0 || stone.y >= size
      || (stone.color !== 'black' && stone.color !== 'white')
    )) throw new Error('棋盘棋子数据无效');
    return this.renderBoard(size, position.stones);
  }

  private async renderBoard(
    size: MiniAppPuzzleResult['boardSize'],
    stones: MiniAppPuzzleStone[],
  ): Promise<string> {
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;left:-10000px;top:0;width:720px;height:720px;';
    document.body.append(container);
    const board = new WebBoard(container);
    try {
      board.initialize({ size, showCoordinates: false, showMoveNumbers: false, theme: 'classic' });
      board.setStones(stones.map(stone => ({
        pos: { x: stone.x, y: stone.y },
        color: stone.color,
      })));
      return await board.toDataURL();
    } finally {
      board.destroy();
      container.remove();
    }
  }
}
