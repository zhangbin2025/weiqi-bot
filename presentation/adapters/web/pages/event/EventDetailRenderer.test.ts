import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAdapterFactory, ICard, IOverlay, IToast } from '../../../../../presentation/core/interfaces';
import { EventDetailRenderer } from './EventDetailRenderer';
import type { IEventFormatter } from './IEventFormatter';

function makeRenderer() {
  const card = {
    setTitle: vi.fn(), setSubtitle: vi.fn(), setContent: vi.fn(), setConfig: vi.fn(),
    onClick: vi.fn(), onAction: vi.fn(), setVisible: vi.fn(), render: vi.fn(),
    ensureBefore: vi.fn(), destroy: vi.fn(),
  } as unknown as ICard;
  const overlay = {
    show: vi.fn(), hide: vi.fn(), setContent: vi.fn(), setProgress: vi.fn(),
    render: vi.fn(), destroy: vi.fn(),
  } as unknown as IOverlay;
  const toast = {
    show: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(),
    info: vi.fn(), closeAll: vi.fn(), destroy: vi.fn(),
  } as unknown as IToast;
  const factory = {
    createCard: () => card,
    createOverlay: () => overlay,
    createToast: () => toast,
  } as unknown as IAdapterFactory;
  const onEditMatchPlayer = vi.fn(async () => undefined);
  const callbacks = {
    onGroupChange: vi.fn(), onTabChange: vi.fn(), onPrevRound: vi.fn(),
    onNextRound: vi.fn(), onPlayerClick: vi.fn(), onShowOpponents: vi.fn(),
    onRankingPluginChange: vi.fn(), onEditMatchPlayer,
  };
  const formatter = {} as IEventFormatter;
  return { renderer: new EventDetailRenderer(callbacks, factory, formatter), onEditMatchPlayer, toast };
}

describe('EventDetailRenderer draft name editing interactions', () => {
  let prompt: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    document.body.innerHTML = '<div data-match-player="p1" data-match-bout="2" data-match-table="5"><a>张三</a></div>';
  });

  afterEach(() => {
    prompt?.mockRestore();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('opens the edit prompt on desktop context menu only when editing is enabled', async () => {
    const { renderer, onEditMatchPlayer } = makeRenderer();
    await renderer.initialize();
    prompt = vi.spyOn(window, 'prompt').mockReturnValue('张三丰');

    const target = document.querySelector('[data-match-player]')!;
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onEditMatchPlayer).not.toHaveBeenCalled();

    renderer.setMatchEditingEnabled(true);
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    target.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(prompt).toHaveBeenCalledWith('修改选手姓名', '张三');
    expect(onEditMatchPlayer).toHaveBeenCalledWith(2, 5, 'p1', '张三丰');
    renderer.destroy();
  });

  it('opens the same edit prompt after a touch long press', async () => {
    const { renderer, onEditMatchPlayer } = makeRenderer();
    await renderer.initialize();
    prompt = vi.spyOn(window, 'prompt').mockReturnValue('张三丰');
    renderer.setMatchEditingEnabled(true);
    vi.useFakeTimers();

    const target = document.querySelector('[data-match-player]')!;
    const pointerDown = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(pointerDown, 'pointerType', { value: 'touch' });
    target.dispatchEvent(pointerDown);
    vi.advanceTimersByTime(600);

    expect(prompt).toHaveBeenCalledWith('修改选手姓名', '张三');
    expect(onEditMatchPlayer).toHaveBeenCalledWith(2, 5, 'p1', '张三丰');
    renderer.destroy();
  });
});
