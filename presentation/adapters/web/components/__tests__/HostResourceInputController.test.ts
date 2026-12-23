import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostResourceInputController } from '../HostResourceInputController';

describe('HostResourceInputController attachment UI', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('首次选择文件立即加入队列并显示附件标签，且只操作所属容器', () => {
    // 模拟页面中另一个复用相同 ID 的资源输入控件。
    document.body.innerHTML = `
      <div id="other">
        <button id="attachBtn" type="button"></button>
        <input id="attachInput" type="file">
        <div id="attachPreview"></div>
        <div id="attachMode"></div>
      </div>
      <div id="chat">
        <button id="attachBtn" type="button"></button>
        <input id="attachInput" type="file">
        <div id="attachPreview"></div>
        <div id="attachMode"></div>
      </div>`;
    const root = document.getElementById('chat')!;
    const input = root.querySelector<HTMLInputElement>('#attachInput')!;
    const button = root.querySelector<HTMLButtonElement>('#attachBtn')!;
    const preview = root.querySelector<HTMLElement>('#attachPreview')!;
    const otherPreview = document.querySelector<HTMLElement>('#other #attachPreview')!;
    const pendingFiles: File[] = [];
    const controller = new HostResourceInputController({
      getPendingFiles: () => pendingFiles,
      isResponding: () => false,
      syncSendState: () => undefined,
    }, root);

    controller.bindAttachUI();
    controller.bindAttachUI();
    const clickSpy = vi.spyOn(input, 'click');
    button.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);

    const file = new File(['%PDF-1.7'], 'first.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change'));

    expect(pendingFiles).toEqual([file]);
    expect(preview.style.display).toBe('flex');
    expect(preview.textContent).toContain('first.pdf');
    expect(otherPreview.textContent).toBe('');
    expect(otherPreview.style.display).not.toBe('flex');
    expect(input.value).toBe('');
  });

  it('清空原生 input 后可再次选择同一个文件', () => {
    document.body.innerHTML = `
      <div id="chat">
        <button id="attachBtn" type="button"></button>
        <input id="attachInput" type="file">
        <div id="attachPreview"></div>
        <div id="attachMode"></div>
      </div>`;
    const root = document.getElementById('chat')!;
    const input = root.querySelector<HTMLInputElement>('#attachInput')!;
    const pendingFiles: File[] = [];
    const controller = new HostResourceInputController({
      getPendingFiles: () => pendingFiles,
      isResponding: () => false,
      syncSendState: () => undefined,
    }, root);
    controller.bindAttachUI();

    const file = new File(['content'], 'same.txt', { type: 'text/plain' });
    for (let i = 0; i < 2; i++) {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new Event('change'));
      expect(input.value).toBe('');
    }

    expect(pendingFiles).toEqual([file, file]);
    expect(root.querySelector('#attachPreview')?.textContent).toContain('same.txt');
    expect(root.querySelectorAll('.attach-chip')).toHaveLength(2);
  });
});
