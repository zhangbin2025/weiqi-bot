export interface MiniAppChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface MiniAppManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  entry: 'index.html';
  category?: string;
}

export interface MiniAppCatalogRef {
  registryUrl: string;
  resourceId: string;
}

export interface MiniAppBundle {
  manifest: MiniAppManifest;
  /** index.html；保留为便捷兼容字段，实际工程文件以 files 为准。 */
  html: string;
  files: Record<string, string>;
  createdAt: number;
  updatedAt: number;
  catalogRef?: MiniAppCatalogRef;
}

export type MiniAppRequest =
  | { id: string; type: 'llm.chat'; messages: MiniAppChatMessage[] }
  | { id: string; type: 'storage.get'; key: string }
  | { id: string; type: 'storage.set'; key: string; value: unknown }
  | { id: string; type: 'network.fetch'; url: string; headers?: Record<string, string> }
  | { id: string; type: 'navigation.open'; path: string; label?: string; query?: Record<string, string>; handoff?: unknown };

export interface MiniAppNetworkResponse {
  url: string;
  status: number;
  statusText: string;
  contentType: string;
  ok: boolean;
  text: string;
}

export interface MiniAppResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface MiniAppHostApi {
  chat(messages: MiniAppChatMessage[]): Promise<string>;
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown): Promise<void>;
  fetch(url: string, headers?: Record<string, string>): Promise<MiniAppNetworkResponse>;
  navigate(path: string, label?: string, query?: Record<string, string>, handoff?: unknown): Promise<void>;
}
