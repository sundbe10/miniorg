import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { LlmClient } from '../src/llm/client.js';
import { generateValidatedOutput } from '../src/llm/structuredValidation.js';

function createMockClient(rawOutputs: string[]): LlmClient {
  let index = 0;

  return {
    async generateStructured() {
      const rawOutput = rawOutputs[Math.min(index, rawOutputs.length - 1)] ?? rawOutputs[rawOutputs.length - 1] ?? '{}';
      index += 1;

      return {
        provider: 'claude-cli',
        model: 'test-model',
        rawOutput,
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2
        }
      };
    }
  };
}

describe('generateValidatedOutput', () => {
  const schema = z.strictObject({
    value: z.string().min(1)
  });

  it('retries after schema mismatch and returns a later valid output', async () => {
    const client = createMockClient([
      JSON.stringify({ value: '' }),
      JSON.stringify({ value: 'ok' })
    ]);

    const result = await generateValidatedOutput({
      client,
      phase: 'TEST_PHASE',
      schemaName: 'test-schema',
      schema,
      systemPrompt: 'system',
      userPrompt: 'user',
      maxRetries: 2
    });

    expect(result.validatedOutput.value).toBe('ok');
    expect(result.retryCount).toBe(1);
  });

  it('injects prior schema diagnostics into retry prompts', async () => {
    const prompts: string[] = [];
    const client: LlmClient = {
      async generateStructured(input) {
        prompts.push(input.userPrompt);

        const rawOutput =
          prompts.length === 1 ? JSON.stringify({ value: '' }) : JSON.stringify({ value: 'ok' });
        return {
          provider: 'claude-cli',
          model: 'test-model',
          rawOutput,
          usage: {
            inputTokens: 1,
            outputTokens: 1,
            totalTokens: 2
          }
        };
      }
    };

    const result = await generateValidatedOutput({
      client,
      phase: 'TEST_PHASE',
      schemaName: 'test-schema',
      schema,
      systemPrompt: 'system',
      userPrompt: 'user',
      maxRetries: 2
    });

    expect(result.validatedOutput.value).toBe('ok');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Previous attempt failed schema validation.');
    expect(prompts[1]).toContain('Schema mismatch');
  });

  it('retries after invalid json and returns a later valid output', async () => {
    const client = createMockClient(['not json', JSON.stringify({ value: 'ok' })]);

    const result = await generateValidatedOutput({
      client,
      phase: 'TEST_PHASE',
      schemaName: 'test-schema',
      schema,
      systemPrompt: 'system',
      userPrompt: 'user',
      maxRetries: 2
    });

    expect(result.validatedOutput.value).toBe('ok');
    expect(result.retryCount).toBe(1);
  });

  it('includes retry classification and request context when transient retries are exhausted', async () => {
    const client: LlmClient = {
      async generateStructured() {
        const error = new Error('provider internal failure') as Error & Record<string, unknown>;
        error.status = 500;
        error.llm_model = 'gpt-5.3-codex';
        error.llm_endpoint = '/v1/chat/completions';
        error.llm_transport = 'chat';
        error.request_id = 'req_123';
        throw error;
      }
    };

    await expect(
      generateValidatedOutput({
        client,
        phase: 'ARCHITECT',
        schemaName: 'architect-output',
        schema,
        systemPrompt: 'system',
        userPrompt: 'user',
        maxRetries: 0
      })
    ).rejects.toThrow(
      'Transient generation failure (classified retryable): provider internal failure (name=Error, status=500, request_id=req_123, llm_endpoint=/v1/chat/completions, llm_model=gpt-5.3-codex, llm_transport=chat, retry_classification=http-status:500)'
    );
  });
});
