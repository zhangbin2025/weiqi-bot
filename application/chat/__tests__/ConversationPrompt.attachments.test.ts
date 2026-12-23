/**
 * 历史重放契约（决策 5A / 第 6 点）：
 * - 附件不计入文本字符预算（否则 base64 图片必被裁成半张）
 * - 不因历史条数窗口而静默丢弃附件
 * - PDF 文字附件原样给模型，不被 maxCharsPerMessage 截断
 * - 标题不碰附件（不会截到一串 base64），见 SessionTitle.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
  buildConversationMessages, CONTEXT_LIMITS, CONVERSATION_SYSTEM_PROMPT,
} from '../ConversationPrompt';
import type { ChatAttachment } from '../ChatAttachment';
import type { ModelPart } from '../../model/IModelGateway';

const imageAttachment = (name: string): ChatAttachment => ({
  kind: 'image',
  mimeType: 'image/png',
  dataUri: `data:image/png;base64,${'A'.repeat(40_000)}`,
  label: name,
});

const pdfTextAttachment = (text: string): ChatAttachment => ({
  kind: 'pdf-text',
  text,
  label: 'doc.pdf',
  sourceUrl: 'https://example.com/doc.pdf',
});

describe('buildConversationMessages 附件重放', () => {
  it('system prompt 说明本地附件由宿主自动提供，网页媒体通过 web 模块查阅', () => {
    const msgs = buildConversationMessages([{ role: 'user', content: '你好' }]);
    expect(msgs[0]!.content).toBe(CONVERSATION_SYSTEM_PROMPT);
    expect(String(msgs[0]!.content)).toContain('help(module=\"web\")');
    expect(String(msgs[0]!.content)).toContain('用户上传的附件由宿主自动解析并随消息提供');
    expect(String(msgs[0]!.content)).not.toContain('web_read_pdf');
    expect(String(msgs[0]!.content)).not.toContain('web_read_image');
  });

  it('图片附件的 base64 不计入字符预算、不被裁成 2000 字符', () => {
    const a = imageAttachment('board.png');
    const msgs = buildConversationMessages([
      { role: 'user', content: '这是什么开局？', attachments: [a] },
    ]);
    const parts = msgs[1]!.content as ModelPart[];
    expect(Array.isArray(parts)).toBe(true);
    const image = parts.find((p) => p.type === 'image');
    expect(image?.type).toBe('image');
    if (image?.type === 'image') {
      expect(image.uri).toBe(a.dataUri); // 完整保留
      expect(image.uri.length).toBeGreaterThan(CONTEXT_LIMITS.maxCharsPerMessage);
    }
  });

  it('PDF 文字附件原样重放（不按单条 2000 字截断），带来源 URL', () => {
    const long = '棋谱内容 '.repeat(1000); // >2000
    const msgs = buildConversationMessages([
      { role: 'user', content: '总结一下', attachments: [pdfTextAttachment(long)] },
    ]);
    const parts = msgs[1]!.content as ModelPart[];
    const textPart = parts.find((p) => p.type === 'text' && p.text.includes('此前读取的 PDF'));
    expect(textPart?.type).toBe('text');
    if (textPart?.type === 'text') {
      expect(textPart.text).toContain(long);
      expect(textPart.text).toContain('https://example.com/doc.pdf');
    }
  });


  it('生成文件附件重放输出任务 ID，支持后续基于原文件转换格式', () => {
    const msgs = buildConversationMessages([{
      role: 'assistant', content: '文件已生成。',
      attachments: [{ kind: 'file', mimeType: 'text/markdown', blob: new Blob(['# 题目']), label: '题目.md', outputTaskId: 'output-task-123' }],
    }]);
    const parts = msgs[1]!.content as ModelPart[];
    const reference = parts.find((part) => part.type === 'text' && part.text.includes('output-task-123'));
    expect(reference?.type).toBe('text');
    if (reference?.type === 'text') expect(reference.text).toContain('format_convert');
  });

  it('完整历史重放时保留早期消息中的附件', () => {
    const history = Array.from({ length: 21 }, (_, i) => ({
      role: 'user' as const,
      content: `msg-${i}`,
      ...(i === 0 ? { attachments: [imageAttachment('old.png')] as ChatAttachment[] } : {}),
    }));
    const msgs = buildConversationMessages(history);
    expect(msgs).toHaveLength(history.length + 1); // + system
    const firstUserParts = msgs[1]!.content as ModelPart[];
    expect(firstUserParts.some((part) => part.type === 'image')).toBe(true);
    expect(msgs[msgs.length - 1]!.content).toBe('msg-20');
  });
});

// 标题口径（含「附件不进标题」）已移到 SessionTitle.test.ts
