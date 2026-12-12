import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DisplayBlockRenderer } from '../DisplayBlockRenderer';

const { parse } = vi.hoisted(() => ({ parse: vi.fn() }));

vi.mock('marked', () => ({
  marked: {
    setOptions: vi.fn(),
    parse,
  },
}));

describe('DisplayBlockRenderer', () => {
  let renderer: DisplayBlockRenderer;
  let container: HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    renderer = new DisplayBlockRenderer();
    container = document.createElement('div');
  });

  it('渲染为独立展示块，并为外链添加安全的新窗口属性', async () => {
    parse.mockResolvedValue(
      '<p>结果</p><a href="https://example.com">外部链接</a><a href="/inside">站内链接</a>',
    );

    await renderer.render(container, '宿主生成的 markdown');

    const block = container.querySelector<HTMLElement>('.markdown-content.display-block');
    expect(block).not.toBeNull();
    expect(block?.querySelector('p')?.textContent).toBe('结果');

    const external = block?.querySelector<HTMLAnchorElement>('a[href^="https://"]');
    expect(external?.target).toBe('_blank');
    expect(external?.rel).toBe('noopener noreferrer');

    const internal = block?.querySelector<HTMLAnchorElement>('a[href="/inside"]');
    expect(internal?.target).toBe('');
    expect(internal?.rel).toBe('');
  });

  it('解析失败时降级为纯文本，不把输入解释为 HTML', async () => {
    parse.mockRejectedValue(new Error('parse failed'));

    await renderer.render(container, '<img src=x onerror=alert(1)>');

    expect(container.querySelector('img')).toBeNull();
    const fallback = container.querySelector<HTMLElement>('.display-block');
    expect(fallback?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(fallback?.classList.contains('markdown-content')).toBe(false);
  });
});
