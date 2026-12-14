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
  html: string;
  createdAt: number;
  updatedAt: number;
  catalogRef?: MiniAppCatalogRef;
}

export type MiniAppRequest =
  | { id: string; type: 'llm.chat'; messages: MiniAppChatMessage[] }
  | { id: string; type: 'storage.get'; key: string }
  | { id: string; type: 'storage.set'; key: string; value: unknown };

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
}
