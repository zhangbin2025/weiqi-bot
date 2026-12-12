/**
 * 消息状态与临时操作提示
 * @module presentation/adapters/web/pages/assistant/MessageStatusRenderer
 */
export class MessageStatusRenderer {
  constructor(
    private readonly resolvePath: (relativePath: string) => string,
  ) {}

  showTyping(): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    // Same turn may enter waiting state repeatedly; reuse one node to avoid duplicate IDs.
    const existingNodes = Array.from(document.querySelectorAll<HTMLElement>('#typingIndicator'));
    if (existingNodes.length > 0) {
      // 若旧版本已留下重复节点，保留最新可见节点并清理旧节点。
      const existing = existingNodes[existingNodes.length - 1]!;
      for (const stale of existingNodes.slice(0, -1)) stale.remove();
      existing.style.display = 'flex';
      return;
    }
    const typingDiv = document.createElement('div');
    typingDiv.id = 'typingIndicator';
    typingDiv.className = 'typing-indicator';
    typingDiv.innerHTML = `
      <div class="message-avatar">🤖</div>
      <div class="typing-label">正在准备回复</div>
      <div class="typing-dots">
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
      </div>
    `;
    chatContainer.appendChild(typingDiv);
    typingDiv.style.display = 'flex';
    typingDiv.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
  showOutputProgress(label: string): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    let progress = document.getElementById('outputProgressIndicator');
    if (!progress) {
      progress = document.createElement('div');
      progress.id = 'outputProgressIndicator';
      progress.className = 'typing-indicator output-progress-indicator';
      const avatar = document.createElement('div');
      avatar.className = 'message-avatar';
      avatar.textContent = '📄';
      const status = document.createElement('div');
      status.className = 'typing-label';
      progress.append(avatar, status);
      chatContainer.appendChild(progress);
    }
    const status = progress.querySelector<HTMLElement>('.typing-label');
    if (status) status.textContent = label;
    progress.style.display = 'flex';
    progress.scrollIntoView({ behavior: 'auto', block: 'end' });
  }

  hideOutputProgress(): void {
    document.getElementById('outputProgressIndicator')?.remove();
  }

  hideTyping(): void {
    // Remove any duplicate nodes left by an older page instance.
    document.querySelectorAll('#typingIndicator').forEach((typingDiv) => typingDiv.remove());
  }
  clearMessages(): void {
    this.lastRenderedMessage = null;
    this.activeStreamingMessage = null;
    this.pluginTraceRenderer.closeDetails();
    const chatContainer = document.getElementById('chatContainer');
    if (chatContainer) {
      // 保留状态提示
      const status = chatContainer.querySelector('.status');
      chatContainer.innerHTML = '';
      if (status) {
        chatContainer.appendChild(status);
      }
    }
  }

  private handleCancelTaskClick(taskId: string): void {
    // 触发自定义事件，让 AssistantUseCase 处理
    const event = new CustomEvent('cancelTaskClick', { 
      detail: { taskId },
      bubbles: true 
    });
    document.dispatchEvent(event);
  }
  
  /**
   * 添加取消任务按钮
   */
  public addCancelButton(taskId: string): void {
    const chatContainer = document.getElementById('chatContainer');
    if (!chatContainer) return;
    
    const lastMessage = chatContainer.lastElementChild as HTMLElement;
    if (!lastMessage) return;
    
    const contentDiv = lastMessage.querySelector('.message-content');
    if (!contentDiv) return;
    
    const cancelButton = document.createElement('button');
    cancelButton.className = 'cancel-task-btn';
    cancelButton.textContent = '取消任务';
    cancelButton.setAttribute('data-task-id', taskId);
    cancelButton.style.cssText = 'margin-top: 12px; padding: 8px 16px; background: #f44336; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 14px;';
    
    cancelButton.addEventListener('click', (e) => {
      e.preventDefault();
      const taskId = (e.target as HTMLElement).getAttribute('data-task-id');
      if (taskId) {
        this.handleCancelTaskClick(taskId);
      }
    });
    
    contentDiv.appendChild(cancelButton);
  }
  showCountdownJump(jumpUrl: string, countdown: number, onCancel: () => void): void {
    const countdownDiv = document.createElement('div');
    countdownDiv.className = 'countdown-banner';
    countdownDiv.style.cssText = 'background: #f0f0f0; padding: 12px; border-radius: 8px; margin-top: 10px; border: 1px solid #e0e0e0;';
    countdownDiv.innerHTML = `
      <div style="display: flex; align-items: center; gap: 8px; white-space: nowrap;">
        <span style="color: #666; font-size: 13px;">
          <span id="countdownNumber" style="color: #667eea; font-weight: 600;">${countdown}</span> 秒后自动跳转
        </span>
        <button id="cancelBtn" style="background: transparent; border: none; cursor: pointer; font-size: 16px; padding: 0; line-height: 1;" title="取消">❌</button>
      </div>
    `;
    const chatContainer = document.getElementById('chatContainer');
    if (chatContainer) {
      const lastMessage = chatContainer.lastElementChild as HTMLElement;
      if (lastMessage) {
        const contentDiv = lastMessage.querySelector('.message-content');
        if (contentDiv) {
          contentDiv.appendChild(countdownDiv);
          contentDiv.classList.add('multi-line');
        }
        lastMessage.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
    }
    let cancelled = false;
    const countdownInterval = setInterval(() => {
      countdown--;
      const countdownNumber = document.getElementById('countdownNumber');
      if (countdownNumber) {
        countdownNumber.textContent = String(countdown);
      }
      if (countdown <= 0 && !cancelled) {
        clearInterval(countdownInterval);
        countdownDiv.remove(); // 跳转前删除提示栏
        window.location.href = this.resolvePath(jumpUrl);
      }
    }, 1000);
    const cancelBtn = document.getElementById('cancelBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        cancelled = true;
        clearInterval(countdownInterval);
        countdownDiv.remove();
        onCancel();
      });
    }
  }
}
