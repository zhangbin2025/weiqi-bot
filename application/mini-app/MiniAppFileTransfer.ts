import type { MiniAppInputResult, MiniAppLLMRequest } from './MiniAppTypes';

interface MiniAppWireFile {
  __weiqiFile: true;
  name: string;
  type: string;
  bytes: ArrayBuffer;
}

/** File 不直接跨沙箱结构化克隆；显式传递字节，避免 Android WebView 丢失正文能力。 */
export async function serializeMiniAppInputResult(input: MiniAppInputResult | null): Promise<unknown> {
  if (!input) return null;
  const files: MiniAppWireFile[] = await Promise.all(input.files.map(async (file) => ({
    __weiqiFile: true,
    name: file.name,
    type: file.type,
    bytes: await file.arrayBuffer(),
  })));
  return { ...input, files };
}

/** 将沙箱传回的文件字节恢复为宿主可读取的 File。 */
export function restoreMiniAppLLMRequest(request: MiniAppLLMRequest): MiniAppLLMRequest {
  if (!Array.isArray(request.files)) return request;
  const files = request.files.map((file) => {
    const wire = file as unknown as Partial<MiniAppWireFile>;
    if (wire.__weiqiFile !== true) return file;
    // ArrayBuffer 经 iframe / WebView 结构化克隆后可能来自不同 realm，
    // instanceof 会误判；用内建标签识别真实 ArrayBuffer。
    if (Object.prototype.toString.call(wire.bytes) !== '[object ArrayBuffer]') {
      throw new Error('小程序附件正文传输无效');
    }
    return new File([wire.bytes as ArrayBuffer], typeof wire.name === 'string' ? wire.name : 'file', {
      type: typeof wire.type === 'string' ? wire.type : 'application/octet-stream',
    });
  });
  return { ...request, files };
}
