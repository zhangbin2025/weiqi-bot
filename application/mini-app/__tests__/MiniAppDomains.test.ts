import { describe, expect, it } from 'vitest';
import { createDefaultKvDomains } from '../../skill/kv/KvDomains';

describe('Mini App storage domains', () => {
  it('工件与运行数据均复用 IndexedDB，且仅宿主可读写', () => {
    const domains = createDefaultKvDomains();
    for (const name of ['mini_apps', 'mini_app_data']) {
      const domain = domains.find((item) => item.name === name);
      expect(domain).toBeDefined();
      expect(domain?.visibility).toBe('opaque');
      expect(domain?.writableBy).toBe('host');
      expect(domain?.driver.id).toContain('indexedDB:weiqi-mini-apps');
    }
    expect(domains.find((item) => item.name === 'mini_apps')?.physicalPrefix)
      .not.toBe(domains.find((item) => item.name === 'mini_app_data')?.physicalPrefix);
  });
});
