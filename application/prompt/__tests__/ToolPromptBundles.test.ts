import { describe, expect, it } from 'vitest';
import { WEB_FETCH_TOOL } from '../../chat/WebFetchTool';
import { WEB_CACHE_READ_TOOL } from '../../chat/WebFetchCache';
import { createBasicPrimitives } from '../../skill/primitives/BasicPrimitives';
import { getToolPromptBundle, withToolPromptSurface } from '../ToolPromptBundles';

describe('稳定工具提示词包', () => {
  it('web_fetch 和 web_cache_read 使用语义 ID，不依赖源码行号', () => {
    expect(getToolPromptBundle('tool.web_fetch').contractVersion).toBe(1);
    expect(getToolPromptBundle('tool.web_cache_read').contractVersion).toBe(1);
    expect(WEB_FETCH_TOOL.description).toContain('web_cache_read');
    expect(WEB_CACHE_READ_TOOL.description).toContain('match');
  });

  it('模型调用和工作流分别读取完整提示词包，参数 schema 保持一致', () => {
    const workflowFetch = withToolPromptSurface(WEB_FETCH_TOOL, 'tool.web_fetch', 'workflow');
    const workflowCache = withToolPromptSurface(WEB_CACHE_READ_TOOL, 'tool.web_cache_read', 'workflow');
    expect(WEB_FETCH_TOOL.description).toContain('预览只是一部分');
    expect(workflowFetch.description).toContain('工作流中抓取');
    expect(workflowFetch.description).not.toBe(WEB_FETCH_TOOL.description);
    expect(workflowFetch.parameters.required).toEqual(WEB_FETCH_TOOL.parameters.required);
    expect(workflowCache.description).toContain('工作流中读取');
    expect(workflowCache.parameters.required).toEqual(WEB_CACHE_READ_TOOL.parameters.required);
  });

  it('工作流原语实际使用 workflow 提示词表面', () => {
    const primitives = createBasicPrimitives({ proxyUrl: 'https://proxy.example', timeoutMs: 1000 });
    const fetch = primitives.find((item) => item.name === 'web_fetch');
    const cache = primitives.find((item) => item.name === 'web_cache_read');
    expect(fetch?.definition.description).toContain('工作流中抓取');
    expect(cache?.definition.description).toContain('工作流中读取');
    expect(fetch?.definition.description).not.toBe(WEB_FETCH_TOOL.description);
  });
});
