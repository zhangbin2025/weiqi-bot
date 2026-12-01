import { describe, expect, it } from 'vitest';
import type { IFileStorage } from '@infrastructure/storage/interfaces/IFileStorage';
import { OutputService } from '../OutputService';
import { createOutputWorkflowOperators } from '../OutputWorkflowOperators';

class MemoryFiles implements IFileStorage {
  private m = new Map<string, Blob>();
  async initialize() {} async upload(p: string, d: Blob | ArrayBuffer) { this.m.set(p, d instanceof Blob ? d : new Blob([d])); }
  async download(p: string) { const b=this.m.get(p); if(!b) throw Error('missing'); return b; }
  async delete(p: string) { this.m.delete(p); } async exists(p: string) { return this.m.has(p); }
  async getMetadata(p: string) { const b=await this.download(p); return { path:p,size:b.size,contentType:b.type,lastModified:new Date() }; }
  async readChunk(p: string,s: number,e: number) { return (await this.download(p)).slice(s,e).arrayBuffer(); }
  async listFiles(p: string) { return [...this.m.keys()].filter(x=>x.startsWith(p)); }
  async createDirectory() {} async deleteDirectory(p: string) { for(const x of await this.listFiles(p)) this.m.delete(x); }
}

describe('Workflow output operators', () => {
  it('提供 create / append / finalize，输出可下载的 A4 HTML 文件', async () => {
    const service = new OutputService(new MemoryFiles());
    const ops = new Map(createOutputWorkflowOperators(service, { exportBlob: async () => ({ success: true }), exportText: async () => ({ success: true }), exportBase64: async () => ({ success: true }), exportJSON: async () => ({ success: true }), isAvailable: () => true, getCapabilities: () => ({ text: true, binary: true, share: false, pickLocation: false, maxFileSize: -1 }) }).map((op) => [op.name, op]));
    expect([...ops.keys()]).toEqual(['output.create', 'output.append', 'output.finalize']);
    const created = (await ops.get('output.create')!.run({ filename: '报告', format: 'html', title: '报告' })).value as { id: string };
    await ops.get('output.append')!.run({ taskId: created.id, content: '# 结论\n正文' });
    const done = (await ops.get('output.finalize')!.run({ taskId: created.id })).value as { filePath: string };
    expect(done.filePath).toContain('.html');
    expect((await service.getFile(created.id)).blob.type).toContain('text/html');
    expect(await (await service.getFile(created.id)).blob.text()).toContain('size:A4');
  });
});
