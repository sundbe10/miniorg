import { describe, expect, it, vi } from 'vitest';
import { createClaudeLlmClient } from '../src/llm/claudeClient.js';

function createMockClaudeOutput(result: string, isError = false) {
  return {
    stdout: JSON.stringify({
      type: 'result',
      result,
      is_error: isError,
      num_turns: 1,
      duration_ms: 1000
    }),
    stderr: '',
    exitCode: isError ? 1 : 0
  };
}

describe('createClaudeLlmClient', () => {
  it('returns structured output from successful Claude CLI response', async () => {
    const mockRunCli = vi.fn().mockResolvedValue(
      createMockClaudeOutput('{"objective": "Build a CLI"}')
    );

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    const output = await client.generateStructured({
      systemPrompt: 'Return JSON only.',
      userPrompt: 'Generate a plan.'
    });

    expect(output.provider).toBe('claude-cli');
    expect(output.rawOutput).toBe('{"objective": "Build a CLI"}');
    expect(output.model).toBe('claude');
    expect(output.usage.inputTokens).toBeNull();
    expect(output.usage.outputTokens).toBeNull();
    expect(output.usage.totalTokens).toBeNull();
  });

  it('extracts JSON from markdown code fences in Claude response', async () => {
    const mockRunCli = vi.fn().mockResolvedValue(
      createMockClaudeOutput('```json\n{"objective": "Build"}\n```')
    );

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    const output = await client.generateStructured({
      systemPrompt: 'Return JSON.',
      userPrompt: 'Plan.'
    });

    expect(output.rawOutput).toBe('{"objective": "Build"}');
  });

  it('extracts JSON from code fences without language tag', async () => {
    const mockRunCli = vi.fn().mockResolvedValue(
      createMockClaudeOutput('```\n{"key": "value"}\n```')
    );

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    const output = await client.generateStructured({
      systemPrompt: 'x',
      userPrompt: 'y'
    });

    expect(output.rawOutput).toBe('{"key": "value"}');
  });

  it('combines system and user prompt in CLI input', async () => {
    const mockRunCli = vi.fn().mockResolvedValue(
      createMockClaudeOutput('{"ok": true}')
    );

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await client.generateStructured({
      systemPrompt: 'You are a PM.',
      userPrompt: 'Generate plan.'
    });

    expect(mockRunCli).toHaveBeenCalledOnce();
    const [prompt] = mockRunCli.mock.calls[0] as [string, string[], number];
    expect(prompt).toContain('You are a PM.');
    expect(prompt).toContain('Generate plan.');
  });

  it('passes correct CLI args for structured output', async () => {
    const mockRunCli = vi.fn().mockResolvedValue(
      createMockClaudeOutput('{"ok": true}')
    );

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await client.generateStructured({
      systemPrompt: 'x',
      userPrompt: 'y'
    });

    const [, args] = mockRunCli.mock.calls[0] as [string, string[], number];
    expect(args).toContain('-p');
    expect(args).toContain('--output-format');
    expect(args).toContain('json');
    expect(args).toContain('--max-turns');
  });

  it('throws when Claude CLI returns an error result', async () => {
    const mockRunCli = vi.fn().mockResolvedValue(
      createMockClaudeOutput('Something went wrong', true)
    );

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await expect(
      client.generateStructured({
        systemPrompt: 'x',
        userPrompt: 'y'
      })
    ).rejects.toThrow('Claude CLI returned an error');
  });

  it('throws when Claude CLI produces no output', async () => {
    const mockRunCli = vi.fn().mockResolvedValue({
      stdout: '',
      stderr: '',
      exitCode: 0
    });

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await expect(
      client.generateStructured({
        systemPrompt: 'x',
        userPrompt: 'y'
      })
    ).rejects.toThrow('no output');
  });

  it('falls back to raw stdout when output is not Claude JSON format', async () => {
    const mockRunCli = vi.fn().mockResolvedValue({
      stdout: '{"objective": "Fallback"}',
      stderr: '',
      exitCode: 0
    });

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    const output = await client.generateStructured({
      systemPrompt: 'x',
      userPrompt: 'y'
    });

    expect(output.rawOutput).toBe('{"objective": "Fallback"}');
  });

  it('handles Claude CLI envelope where result is null', async () => {
    const mockRunCli = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        type: 'result',
        subtype: 'success',
        result: null,
        is_error: false,
        session_id: 'abc-123',
        duration_ms: 1000
      }),
      stderr: '',
      exitCode: 0
    });

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await expect(
      client.generateStructured({
        systemPrompt: 'x',
        userPrompt: 'y'
      })
    ).rejects.toThrow('no output');
  });

  it('handles Claude CLI envelope where result is undefined (missing key)', async () => {
    const mockRunCli = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'abc-123',
        duration_ms: 1000
      }),
      stderr: '',
      exitCode: 0
    });

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await expect(
      client.generateStructured({
        systemPrompt: 'x',
        userPrompt: 'y'
      })
    ).rejects.toThrow('no output');
  });

  it('handles Claude CLI envelope where is_error is true and result is null', async () => {
    const mockRunCli = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        type: 'result',
        subtype: 'error',
        result: null,
        is_error: true,
        session_id: 'abc-123',
        errors: ['Model overloaded']
      }),
      stderr: '',
      exitCode: 1
    });

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await expect(
      client.generateStructured({
        systemPrompt: 'x',
        userPrompt: 'y'
      })
    ).rejects.toThrow('Claude CLI returned an error');
  });

  it('propagates CLI runner errors directly', async () => {
    const error = new Error('Claude CLI not found');
    const mockRunCli = vi.fn().mockRejectedValue(error);

    const client = createClaudeLlmClient({ runCli: mockRunCli });
    await expect(
      client.generateStructured({
        systemPrompt: 'x',
        userPrompt: 'y'
      })
    ).rejects.toThrow('Claude CLI not found');
  });
});
