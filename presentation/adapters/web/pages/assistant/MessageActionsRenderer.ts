/**
 * 消息操作栏渲染：复制、删除和触屏长按交互。
 * 不负责消息正文或消息生命周期。
 */
export class MessageActionsRenderer {
  private messageActions?: {
    onDelete: (
      role: 'user' | 'assistant',
      content: string,
      timestamp?: number,
      messageId?: string,
    ) => Promise<boolean>;
    onToggleContextLink?: (messageId: string, linked: boolean) => Promise<boolean>;
  };

  setMessageActions(actions: {
    onDelete: (
      role: 'user' | 'assistant',
      content: string,
      timestamp?: number,
      messageId?: string,
    ) => Promise<boolean>;
    onToggleContextLink?: (messageId: string, linked: boolean) => Promise<boolean>;
  }): void {
    this.messageActions = actions;
  }

  /** 把删除所需的原始字段绑定到消息节点，避免从渲染后的 innerText 反推历史 content。 */
  bindDeleteIdentity(
    messageDiv: HTMLElement,
    content: string,
    isUser: boolean,
    timestamp?: number,
    messageId?: string,
  ): void {
    // 老会话没有 messageId 时不要生成临时 id：否则 deleteMessage 会按这个不存在的 id 精确查找，
    // 反而跳过 content/timestamp 的兼容回退。
    if (messageId) messageDiv.dataset['messageId'] = messageId;
    else delete messageDiv.dataset['messageId'];
    messageDiv.dataset['messageRole'] = isUser ? 'user' : 'assistant';
    messageDiv.dataset['messageContent'] = content;
    if (timestamp !== undefined) messageDiv.dataset['messageTimestamp'] = String(timestamp);
    else delete messageDiv.dataset['messageTimestamp'];
  }

  attachContextLinkAction(messageDiv: HTMLElement, toolbar: HTMLElement, contextLinked = false): void {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `message-action-btn message-action-context-link${contextLinked ? ' is-linked' : ''}`;
    button.title = contextLinked ? '已引用' : '引用';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(contextLinked));
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3-3A5 5 0 0 0 13 2.93l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.07 0l-3 3A5 5 0 0 0 11 21.07l1.72-1.71"></path></svg>';
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      const messageId = messageDiv.dataset['messageId'];
      if (!messageId || !this.messageActions?.onToggleContextLink) return;
      button.disabled = true;
      try {
        const next = !button.classList.contains('is-linked');
        if (await this.messageActions.onToggleContextLink(messageId, next)) {
          button.classList.toggle('is-linked', next);
          button.title = next ? '已引用' : '引用';
          button.setAttribute('aria-label', button.title);
          button.setAttribute('aria-pressed', String(next));
        }
      } catch (error) {
        console.error('[AssistantRenderer] 更新引用状态失败:', error);
      } finally {
        button.disabled = false;
      }
    });
    toolbar.insertBefore(button, toolbar.firstChild);
  }

  attachMessageActions(
    messageDiv: HTMLElement,
    content: string,
    isUser: boolean,
    timestamp?: number,
    showDeleteAction = true,
    messageId?: string,
  ): HTMLElement {
    const toolbar = document.createElement('div');
    toolbar.className = 'message-actions';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', '消息操作');

    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'message-action-btn';
    copyButton.title = '复制消息';
    copyButton.setAttribute('aria-label', '复制消息');
    const copyIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"></rect><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"></path></svg>';
    copyButton.innerHTML = copyIcon;
    let copiedResetTimer: number | undefined;
    copyButton.addEventListener('click', async (event) => {
      event.stopPropagation();
      try {
        const content = messageDiv.querySelector<HTMLElement>('.message-content')?.innerText ?? '';
        const electronAPI = (window as any).electronAPI;
        if (electronAPI?.isDesktop && typeof electronAPI.bridge === 'function') {
          const result = electronAPI.bridge(`clipboard:write:${JSON.stringify(content)}`);
          const response = JSON.parse(result || '{}');
          if (response.error || response.success !== true) {
            throw new Error(response.error || '桌面剪贴板写入失败');
          }
        } else {
          if (!navigator.clipboard?.writeText) throw new Error('当前环境不支持剪贴板写入');
          await navigator.clipboard.writeText(content);
        }
        copyButton.title = '已复制';
        copyButton.setAttribute('aria-label', '已复制');
        copyButton.classList.add('is-copied');
        copyButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5 9.5 17 19 7"></path></svg>';
        if (copiedResetTimer !== undefined) window.clearTimeout(copiedResetTimer);
        copiedResetTimer = window.setTimeout(() => {
          copyButton.title = '复制消息';
          copyButton.setAttribute('aria-label', '复制消息');
          copyButton.classList.remove('is-copied');
          copyButton.innerHTML = copyIcon;
          copiedResetTimer = undefined;
        }, 1200);
      } catch (error) {
        console.warn('[AssistantRenderer] 复制消息失败:', error);
      }
    });

    toolbar.append(copyButton);
    if (showDeleteAction) {
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'message-action-btn message-action-delete';
      deleteButton.title = '删除消息';
      deleteButton.setAttribute('aria-label', '删除消息');
      deleteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"></path></svg>';
      deleteButton.addEventListener('click', async (event) => {
        event.stopPropagation();
        deleteButton.disabled = true;
        try {
          const role = messageDiv.dataset['messageRole'] === 'user' ? 'user' : 'assistant';
          const originalContent = messageDiv.dataset['messageContent'] ?? content;
          const rawTimestamp = messageDiv.dataset['messageTimestamp'];
          const originalTimestamp = rawTimestamp === undefined ? timestamp : Number(rawTimestamp);
          const messageId = messageDiv.dataset['messageId'];
          const deleted = await this.messageActions?.onDelete(role, originalContent, originalTimestamp, messageId);
          if (deleted) messageDiv.remove();
        } catch (error) {
          console.error('[AssistantRenderer] 删除消息失败:', error);
        } finally {
          deleteButton.disabled = false;
          messageDiv.classList.remove('message-actions-visible');
        }
      });
      toolbar.append(deleteButton);
    }

    let pressTimer: number | undefined;
    let longPressTriggered = false;
    let startX = 0;
    let startY = 0;
    const cancelPress = () => {
      if (pressTimer !== undefined) window.clearTimeout(pressTimer);
      pressTimer = undefined;
    };
    messageDiv.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse') return;
      startX = event.clientX;
      startY = event.clientY;
      cancelPress();
      pressTimer = window.setTimeout(() => {
        messageDiv.classList.add('message-actions-visible');
        longPressTriggered = true;
        pressTimer = undefined;
      }, 500);
    }, { passive: true });
    messageDiv.addEventListener('pointermove', (event) => {
      if (Math.abs(event.clientX - startX) > 10 || Math.abs(event.clientY - startY) > 10) cancelPress();
    }, { passive: true });
    messageDiv.addEventListener('pointerup', cancelPress, { passive: true });
    messageDiv.addEventListener('pointercancel', cancelPress, { passive: true });
    messageDiv.addEventListener('contextmenu', (event) => {
      // 只拦截触屏设备的系统长按菜单；桌面右键菜单保持浏览器默认行为。
      if (typeof window.matchMedia === 'function'
        && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
        event.preventDefault();
        messageDiv.classList.add('message-actions-visible');
      }
    });
    messageDiv.addEventListener('click', (event) => {
      if ((event.target as HTMLElement).closest('.message-actions')) {
        longPressTriggered = false;
        return;
      }
      if (longPressTriggered) {
        longPressTriggered = false;
        event.preventDefault();
        return;
      }
      if (messageDiv.classList.contains('message-actions-visible')) messageDiv.classList.remove('message-actions-visible');
    });
    return toolbar;
  }

}
