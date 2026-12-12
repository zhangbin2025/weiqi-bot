/**
 * 实体参数值展示格式化
 *
 * 将普通值、长文本和 URL 转换为消息实体列表使用的展示内容。
 */
import {
  isLibUrl, describeLibUrl, isKatagoUrl, describeKatagoUrl,
} from '../../../../../domain/intent/libUrl';

export class EntityValueFormatter {
  /**
   * 格式化实体值
   * 如果是 URL，缩短显示并转为链接
   * 如果是长文本（如 SGF、URL、文本），截断显示
   */
  format(key: string, value: any): string {
    if (typeof value !== 'string') {
      return String(value);
    }

    // 统一处理所有长参数值（手机屏幕宽度有限）
    const MAX_DISPLAY_LENGTH = 30;

    // 检查是否是 URL
    if (this.isUrl(value)) {
      const displayText = this.shortenUrl(value);
      // lib:// / katago:// 是内置棋谱库协议，不是可跳转的外链，只做文字展示
      if (isLibUrl(value) || isKatagoUrl(value)) {
        return `<span style="color: #667eea;">${displayText}</span>`;
      }
      return `<a href="${value}" target="_blank" style="color: #667eea; text-decoration: none;">${displayText}</a>`;
    }

    // 截断长文本
    if (value.length > MAX_DISPLAY_LENGTH) {
      return value.substring(0, MAX_DISPLAY_LENGTH) + '...';
    }

    return value;
  }

  /**
   * 检查是否是 URL（在线链接 + 内置棋谱库 lib:// / katago://）
   */
  private isUrl(text: string): boolean {
    return text.startsWith('http://') || text.startsWith('https://') || text.startsWith('lib://') || text.startsWith('katago://');
  }

  /**
   * 缩短 URL 显示
   */
  private shortenUrl(url: string): string {
    // 内置棋谱库链接：用可读描述代替裸 URL
    if (isLibUrl(url)) {
      return describeLibUrl(url);
    }
    // KataGo 归档链接：同样用可读描述代替裸 URL
    if (isKatagoUrl(url)) {
      return describeKatagoUrl(url);
    }
    try {
      const urlObj = new URL(url);
      const domain = urlObj.hostname;
      const path = urlObj.pathname;
      // 如果路径很短，显示完整路径
      if (path.length <= 20) {
        return `${domain}${path}`;
      }
      // 否则截断路径
      return `${domain}${path.substring(0, 15)}...`;
    } catch {
      // 解析失败，返回原始 URL（如果太长则截断）
      if (url.length <= 30) {
        return url;
      }
      return url.substring(0, 25) + '...';
    }
  }
}
