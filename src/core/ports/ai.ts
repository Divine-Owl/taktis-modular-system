import type { PortResult } from './result';

export interface AiPort {
  complete(input: {
    moduleId: string;
    prompt: string;
    context?: string[];
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<PortResult<{ text: string; tokensIn: number; tokensOut: number }>>;
}
