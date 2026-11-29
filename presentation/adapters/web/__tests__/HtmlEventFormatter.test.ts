import { describe, expect, it } from 'vitest';
import { HtmlEventFormatter } from '../HtmlEventFormatter';
import type { Match } from '../../../../services/event/types';

const match: Match = {
  bout: 3, table: 7,
  p1Id: 101, p1Name: '张三', p1Score: 2,
  p2Id: 102, p2Name: '李四', p2Score: 0,
};

describe('HtmlEventFormatter draft match player targets', () => {
  it('renders stable side, round and table identifiers for both player names', () => {
    const html = new HtmlEventFormatter().formatMatchCard(match);
    expect(html).toContain('data-match-player="p1" data-match-bout="3" data-match-table="7"');
    expect(html).toContain('data-match-player="p2" data-match-bout="3" data-match-table="7"');
    expect(html).toContain('>张三</a>');
    expect(html).toContain('>李四</a>');
  });

  it('does not render an editable target for a bye slot', () => {
    const byeMatch = { ...match, p2Id: 0, p2Name: '' };
    const html = new HtmlEventFormatter().formatMatchCard(byeMatch);
    expect(html).toContain('data-match-player="p1"');
    expect(html).not.toContain('data-match-player="p2"');
  });
});
