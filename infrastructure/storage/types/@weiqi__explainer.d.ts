/** Type declarations for the browser-local structured Go explainer. */
declare module '@weiqi/explainer' {
  export interface ExplainerMove {
    color: 'black' | 'white';
    kind: 'play' | 'pass';
    x?: number;
    y?: number;
  }

  export interface ExplainerVariation {
    id: string;
    role: 'correct' | 'incorrect' | 'alternative' | 'unknown';
    moves: ExplainerMove[];
  }

  export interface ExplainerProblem {
    problemId: string;
    boardSize: 9 | 13 | 19;
    nextPlayer: 'black' | 'white';
    stones: Array<{ x: number; y: number; color: 'black' | 'white' }>;
    variations: ExplainerVariation[];
  }

  export interface ExplainerModelInfo {
    modelId: string;
    version: string;
    artifactSha256?: string;
    manifestSha256?: string;
  }

  export interface ExplainerInstance {
    initialize(): Promise<ExplainerModelInfo>;
    infer(problem: ExplainerProblem): Promise<{
      understanding: Record<string, unknown>;
      model: ExplainerModelInfo;
    }>;
    dispose(): Promise<void>;
  }

  export function createExplainer(options?: {
    assetBaseUrl?: string;
    maxTokens?: number;
  }): ExplainerInstance;

  export function createExplainerV4(options?: {
    assetBaseUrl?: string;
  }): ExplainerInstance;
}
