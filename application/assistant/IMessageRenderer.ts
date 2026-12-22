/**
 * 消息渲染器接口
 * @module application/assistant/IMessageRenderer
 */
import type { IntentConfig } from '../../domain/intent/intent-config';
import type { PluginTraceStep } from '../../domain/plugin/types';
import type { ChatAttachment } from '../chat/ChatAttachment';
/**
 * 消息渲染器接口
 * 由表现层实现，用于渲染消息到 UI
 */
export interface TraceKnowledgeSaveResult {
  message: string;
  content: string;
}

export interface IMessageRenderer {
  /**
   * 渲染消息
   * @param text 消息文本
   * @param isUser 是否为用户消息
   * @param intent 意图（可选）
   * @param entities 实体（可选）
   * @param actionUrl 跳转 URL（可选）
   * @param actionText 按钮文本（可选）
   * @param useTypewriter 是否使用打字机效果
   * @param taskId 任务 ID（可选）
   * @param timestamp 时间戳（可选）
   * @param variant 消息变体：'chat' 表示闲聊回复，渲染器会套用专属气泡样式；
   *                不传则保持默认（功能消息 / 带意图标签的消息）
   * @param displayMarkdown 宿主生成的结构化 markdown 展示块。
   *                由渲染器单独渲染成用户可见内容，不经过模型回复文本、不写
   *                ChatMessage.content、不进模型上下文。安全前提是外部数据已由
   *                宿主在生成侧逐项转义（见 DisplayJsonListPrimitive）。
   */
  renderMessage(
    text: string,
    isUser: boolean,
    intent?: string | null,
    entities?: Record<string, any> | null,
    actionUrl?: string,
    actionText?: string,
    useTypewriter?: boolean,
    taskId?: string,
    timestamp?: number,
    variant?: 'chat',
    displayMarkdown?: string,
    attachments?: ChatAttachment[],
    showDeleteAction?: boolean,
    messageId?: string
  ): Promise<void>;
  /** 将附件卡片追加到刚刚渲染的助手消息（兼容旧调用方）。 */
  renderAttachments?(attachments: ChatAttachment[]): void;
  /** 统一实时生成与历史回放附件的下载入口（App 使用原生 SAF 桥接）。 */
  setAttachmentDownloadHandler?(handler: (blob: Blob, filename: string) => Promise<void> | void): void;
  /** 在独立预览层打开生成的文本文件。 */
  previewFile?(blob: Blob, filename: string): void;
  /** 创建一个临时助手消息块，用于显示模型流式输出；不写入会话历史。 */
  beginStreamingMessage?(): boolean;
  /** 向当前流式助手消息追加文本片段。 */
  appendStreamingMessage?(delta: string): void;
  /** 当前模型响应转为工具调用时，撤销尚未完成的临时文本消息。 */
  resetStreamingMessage?(): void;
  /** 将流式消息定稿为正常 Markdown 消息，并追加宿主链接/展示块/附件。 */
  finishStreamingMessage?(
    text: string,
    actionUrl?: string,
    actionText?: string,
    displayMarkdown?: string,
    attachments?: ChatAttachment[],
    timestamp?: number,
    messageId?: string,
  ): Promise<void>;
  /**
   * 清空所有消息
   */
  clearMessages(): void;
  /**
   * 显示打字状态
   */
  showTyping(): void;
  /**
   * 隐藏打字状态
   */
  hideTyping(): void;
  /** 显示/更新独立的文件生成进度；生命周期不受普通打字提示和正文流式输出影响。 */
  showOutputProgress?(label: string): void;
  /** 隐藏文件生成进度。 */
  hideOutputProgress?(): void;
  /**
   * 显示倒计时跳转
   * @param jumpUrl 跳转 URL
   * @param countdown 倒计时秒数
   * @param onCancel 取消回调
   */
  showCountdownJump(jumpUrl: string, countdown: number, onCancel: () => void): void;
  /**
   * 全量渲染「过程」的可折叠日志（可选实现，兼容旧行为）。
   *
   * 纯展示、不写入会话历史；表现层必须全程用 textContent 构造，
   * 禁止把步骤文本交给 marked/innerHTML。
   *
   * @param title 过程块标题。不传则用默认的「插件调试过程」；
   *              网络智能体传「🌐 访问过程」。
   */
  renderPluginTrace?(steps: PluginTraceStep[], title?: string): Promise<void>;

  // ---------- 实时过程日志（可选实现，优先于全量渲染） ----------
  /**
   * 开启一个实时过程块。必须在任何 append 之前调用；重复调用视为开启新一轮。
   * 返回 false 表示渲染器不支持实时模式，调用方应回退到全量 renderPluginTrace。
   *
   * @param title 过程块标题。不传则用默认的「插件调试过程」。
   */
  beginPluginTrace?(title?: string, onTaskUpgrade?: () => void, onSaveKnowledge?: () => Promise<TraceKnowledgeSaveResult | string | void>): boolean;
  setPluginTraceTaskMode?(): void;
  /** 实时追加一步（步骤产生时立刻调用），逐步出现在折叠块里 */
  appendPluginTraceStep?(step: PluginTraceStep): void;
  /** 更新当前最后一条实时步骤（用于将执行中状态替换为执行结果）。 */
  updateLastPluginTraceStep?(step: PluginTraceStep): void;
  /** 收尾：更新标题为最终状态、停止进行中动画 */
  finishPluginTrace?(ok: boolean, canceled?: boolean): void;
}
