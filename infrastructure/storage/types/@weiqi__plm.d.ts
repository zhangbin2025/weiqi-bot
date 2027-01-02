declare module '@weiqi/plm' {
  export interface PlmMove {
    color: 'black' | 'white';
    kind: 'play' | 'pass';
    x?: number;
    y?: number;
  }
  export interface PlmProblem {
    problemId: string;
    boardSize: 9 | 13 | 19;
    nextPlayer: 'black' | 'white';
    difficulty?: string;
    stones: Array<{ x: number; y: number; color: 'black' | 'white' }>;
    variations: Array<{
      id: string;
      role: 'correct' | 'incorrect' | 'alternative' | 'unknown';
      moves: PlmMove[];
    }>;
  }
  export interface PlmModelInfo {
    modelId: 'weiqi-plm-v4-purpose';
    version: string;
    conceptCount: number;
    featureCount: 191;
    artifactSha256?: string;
    manifestSha256?: string;
  }
  export interface PlmInstance {
    initialize(): Promise<PlmModelInfo>;
    infer(problem: PlmProblem): Promise<{
      understanding: Record<string, unknown>;
      model: PlmModelInfo;
    }>;
    dispose(): Promise<void>;
  }
  export function createPlm(options?: { assetBaseUrl?: string }): PlmInstance;
}
