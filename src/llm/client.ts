export type LlmUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
};

export type GenerateStructuredInput = {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  temperature?: number;
};

export type GenerateStructuredOutput = {
  provider: string;
  model: string;
  rawOutput: string;
  usage: LlmUsage;
};

export interface LlmClient {
  generateStructured(
    input: GenerateStructuredInput
  ): Promise<GenerateStructuredOutput>;
}
