import { describe, expect, it, vi } from 'vitest';
import type { IFileStorage } from '@infrastructure/storage/interfaces/IFileStorage';
import { OutputService } from '../OutputService';
import { createOutputPrimitives } from '../OutputPrimitives';

class Files implements IFileStorage {
  private values = new Map<string, Blob>();
  async initialize() {} async upload(p: string, d: Blob | ArrayBuffer) { this.values.set(p, d instanceof Blob ? d : new Blob([d])); }
  async download(p: string) { const b=this.values.get(p); if(!b) throw Error('missing'); return b; }
  async delete(p: string) { this.values.delete(p); } async exists(p: string) { return this.values.has(p); }
  async getMetadata(p: string) { const b=await this.download(p); return { path:p,size:b.size,contentType:b.type,lastModified:new Date() }; }
  async readChunk(p: string,s: number,e: number) { return (await this.download(p)).slice(s,e).arrayBuffer(); }
  async listFiles(p: string) { return [...this.values.keys()].filter(x=>x.startsWith(p)); }
  async createDirectory() {} async deleteDirectory(p: string) { for(const x of await this.listFiles(p)) this.values.delete(x); }
}

describe('LLM output primitives', () => {
  it('creates, appends, finalizes and exports; content operations do not consume decision budget', async () => {
    const service = new OutputService(new Files());
    const exportBlob = vi.fn(async () => ({ success: true }));
    const primitives = new Map(createOutputPrimitives(service, {
      exportBlob, exportText: vi.fn(), exportBase64: vi.fn(), exportJSON: vi.fn(),
      isAvailable: () => true,
      getCapabilities: () => ({ text: true, binary: true, share: false, pickLocation: false, maxFileSize: -1 }),
    }).map((p) => [p.name, p]));
    const create = primitives.get('output_create')!;
    const append = primitives.get('output_append')!;
    const finalize = primitives.get('output_finalize')!;
    const created = await create.execute({ filename: '题目集', format: 'html', title: '围棋题目集' });
    expect(created.ok).toBe(true); expect(created.preparatory).toBe(true);
    const id = (created.value as { id: string }).id;
    const part = await append.execute({ taskId: id, content: '# 第一章\n题目' });
    expect(part.ok).toBe(true); expect(part.preparatory).toBe(true);
    const done = await finalize.execute({ taskId: id });
    expect(done.ok).toBe(true); expect(done.preparatory).toBe(true);
    expect(exportBlob).toHaveBeenCalledOnce();
  });
});
