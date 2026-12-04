/** 生成页面内稳定的消息标识，供 DOM 删除按钮与会话历史共用。 */
export function createMessageId(): string {
  return `msg:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}
