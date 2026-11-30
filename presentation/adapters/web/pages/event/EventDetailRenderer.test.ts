import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IAdapterFactory, ICard, IOverlay, IToast, IDialog } from '../../../../core/interfaces';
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
  const dialog = {
    show: vi.fn(async () => '张三丰'), close: vi.fn(), setContent: vi.fn(), destroy: vi.fn(),
  } as unknown as IDialog;
  const factory = {
    createCard: () => card,
    createOverlay: () => overlay,
    createToast: () => toast,
    createDialog: () => dialog,
  } as unknown as IAdapterFactory;
  const onEditMatchPlayer = vi.fn(async () => undefined);
  const callbacks = {
    onGroupChange: vi.fn(), onTabChange: vi.fn(), onPrevRound: vi.fn(),
    onNextRound: vi.fn(), onPlayerClick: vi.fn(), onShowOpponents: vi.fn(),
    onRankingPluginChange: vi.fn(), onEditMatchPlayer,
  };
  const formatter = {} as IEventFormatter;
  return { renderer: new EventDetailRenderer(callbacks, factory, formatter), onEditMatchPlayer, toast, dialog };
}

describe('EventDetailRenderer draft name editing interactions', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div data-match-player="p1" data-match-bout="2" data-match-table="5"><a>张三</a></div>';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('opens the app dialog on desktop context menu only when editing is enabled', async () => {
    const { renderer, onEditMatchPlayer, dialog } = makeRenderer();
    await renderer.initialize();

    const target = document.querySelector('[data-match-player]')!;
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(onEditMatchPlayer).not.toHaveBeenCalled();

    renderer.setMatchEditingEnabled(true);
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    target.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(dialog.show).toHaveBeenCalledWith({
      type: 'prompt', title: '修改选手姓名', inputDefaultValue: '张三',
      inputPlaceholder: '请输入选手姓名', confirmText: '保存',
    });
    await Promise.resolve();
    expect(onEditMatchPlayer).toHaveBeenCalledWith(2, 5, 'p1', '张三丰');
    renderer.destroy();
  });

  it('opens the app dialog after a touch long press', async () => {
    const { renderer, onEditMatchPlayer, dialog } = makeRenderer();
    await renderer.initialize();
    renderer.setMatchEditingEnabled(true);
    vi.useFakeTimers();

    const target = document.querySelector('[data-match-player]')!;
    const pointerDown = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(pointerDown, 'pointerType', { value: 'touch' });
    target.dispatchEvent(pointerDown);
    vi.advanceTimersByTime(600);

    expect(dialog.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt', inputDefaultValue: '张三' }));
    await vi.waitFor(() => expect(onEditMatchPlayer).toHaveBeenCalledWith(2, 5, 'p1', '张三丰'));
    renderer.destroy();
  });
});
