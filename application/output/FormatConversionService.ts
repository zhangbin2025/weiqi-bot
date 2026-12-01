import type { OutputService } from './OutputService';
import { createPrintableHtml } from './MarkdownToHtml';

/** 可选格式转换能力；与 Output 生命周期解耦，永不隐式执行。 */
export class FormatConversionService {
  constructor(private readonly output: OutputService) {}

  async convert(input: { sourceTaskId: string; targetFormat: 'html'; filename?: string; title?: string }): Promise<{ taskId: string; filename: string }> {
    const source = await this.output.getFile(input.sourceTaskId);
    if (source.task.format !== 'markdown') throw new Error('当前仅支持 Markdown 转 HTML');
    const markdown = await source.blob.text();
    const title = input.title?.trim() || source.task.title;
    const html = createPrintableHtml(title, markdown, 'markdown');
    const task = await this.output.create({ filename: input.filename || source.task.filename.replace(/\.md$/i, ''), format: input.targetFormat, title });
    for (let offset = 0; offset < html.length; offset += 64 * 1024) {
      await this.output.append(task.id, html.slice(offset, offset + 64 * 1024));
    }
    const completed = await this.output.finalize(task.id);
    return { taskId: completed.id, filename: completed.filename };
  }
}
