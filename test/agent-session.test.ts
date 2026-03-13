import { describe, expect, it, vi } from 'vitest';
import {
  runAgentSession,
  AgentSessionError,
  DEFAULT_ALLOWED_TOOLS,
  DEFAULT_MAX_TURNS,
  DEFAULT_TIMEOUT_MS
} from '../src/agent/session.js';
import type { AgentSessionConfig, CliOutput, RunCliFn } from '../src/agent/session.js';

type CallRecord = {
  prompt: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
};

function createMockCli(response: Partial<CliOutput> = {}) {
  const calls: CallRecord[] = [];
  const runCli: RunCliFn = async (prompt, args, cwd, timeoutMs) => {
    calls.push({ prompt, args, cwd, timeoutMs });
    return {
      stdout: response.stdout ?? '',
      stderr: response.stderr ?? '',
      exitCode: response.exitCode ?? 0
    };
  };
  return { runCli, calls };
}

function validJsonOutput(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: 'result',
    subtype: 'success',
    result: 'Implementation complete',
    is_error: false,
    num_turns: 5,
    duration_ms: 3000,
    ...overrides
  });
}

describe('runAgentSession', () => {
  const baseConfig: AgentSessionConfig = {
    prompt: 'Test prompt',
    workspaceRoot: '/tmp/test'
  };

  it('parses valid JSON output from claude CLI', async () => {
    const { runCli } = createMockCli({ stdout: validJsonOutput() });
    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.result).toBe('Implementation complete');
    expect(result.isError).toBe(false);
    expect(result.turnCount).toBe(5);
    expect(result.durationMs).toBe(3000);
  });

  it('reports error when agent returns is_error true', async () => {
    const { runCli } = createMockCli({
      stdout: validJsonOutput({
        result: 'Reached max turns',
        is_error: true,
        num_turns: 80,
        subtype: 'error_max_turns'
      })
    });

    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.isError).toBe(true);
    expect(result.turnCount).toBe(80);
    expect(result.result).toBe('Reached max turns');
  });

  it('falls back to raw stdout when output is not JSON', async () => {
    const { runCli } = createMockCli({ stdout: 'Raw text response' });
    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.result).toBe('Raw text response');
    expect(result.turnCount).toBe(0);
    expect(result.isError).toBe(false);
  });

  it('marks raw fallback as error when exit code is non-zero', async () => {
    const { runCli } = createMockCli({ stdout: 'Error output', exitCode: 1 });
    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.result).toBe('Error output');
    expect(result.isError).toBe(true);
  });

  it('throws AgentSessionError when CLI produces no output', async () => {
    const { runCli } = createMockCli({ stdout: '', exitCode: 1 });

    await expect(runAgentSession(baseConfig, { runCli })).rejects.toThrow(
      AgentSessionError
    );
    await expect(runAgentSession(baseConfig, { runCli })).rejects.toThrow(
      /no output/
    );
  });

  it('throws AgentSessionError when CLI produces only whitespace', async () => {
    const { runCli } = createMockCli({ stdout: '  \n  ' });

    await expect(runAgentSession(baseConfig, { runCli })).rejects.toThrow(
      AgentSessionError
    );
  });

  it('propagates AgentSessionError from runCli', async () => {
    const runCli: RunCliFn = async () => {
      throw new AgentSessionError(
        'CLI not found',
        'AGENT_NOT_FOUND',
        'Install Claude Code'
      );
    };

    const error = await runAgentSession(baseConfig, { runCli }).catch(
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(AgentSessionError);
    expect((error as AgentSessionError).code).toBe('AGENT_NOT_FOUND');
  });

  it('passes default allowed tools to CLI', async () => {
    const { runCli, calls } = createMockCli({ stdout: validJsonOutput() });
    await runAgentSession(baseConfig, { runCli });

    const args = calls[0]?.args ?? [];
    const toolsIdx = args.indexOf('--allowedTools');
    expect(toolsIdx).toBeGreaterThanOrEqual(0);
    expect(args[toolsIdx + 1]).toBe(DEFAULT_ALLOWED_TOOLS.join(','));
  });

  it('passes custom tools and max turns', async () => {
    const { runCli, calls } = createMockCli({ stdout: validJsonOutput() });
    await runAgentSession(
      { ...baseConfig, allowedTools: ['Read', 'Grep'], maxTurns: 20 },
      { runCli }
    );

    const args = calls[0]?.args ?? [];
    const toolsIdx = args.indexOf('--allowedTools');
    expect(args[toolsIdx + 1]).toBe('Read,Grep');
    const turnsIdx = args.indexOf('--max-turns');
    expect(args[turnsIdx + 1]).toBe('20');
  });

  it('passes custom timeout to runCli', async () => {
    const { runCli, calls } = createMockCli({ stdout: validJsonOutput() });
    await runAgentSession({ ...baseConfig, timeoutMs: 60000 }, { runCli });

    expect(calls[0]?.timeoutMs).toBe(60000);
  });

  it('uses default timeout when not specified', async () => {
    const { runCli, calls } = createMockCli({ stdout: validJsonOutput() });
    await runAgentSession(baseConfig, { runCli });

    expect(calls[0]?.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  });

  it('passes prompt and workspace to runCli', async () => {
    const { runCli, calls } = createMockCli({ stdout: validJsonOutput() });
    await runAgentSession(
      { prompt: 'Build a feature', workspaceRoot: '/my/project' },
      { runCli }
    );

    expect(calls[0]?.prompt).toBe('Build a feature');
    expect(calls[0]?.cwd).toBe('/my/project');
  });

  it('includes -p and --output-format json in args', async () => {
    const { runCli, calls } = createMockCli({ stdout: validJsonOutput() });
    await runAgentSession(baseConfig, { runCli });

    const args = calls[0]?.args ?? [];
    expect(args).toContain('-p');
    const fmtIdx = args.indexOf('--output-format');
    expect(args[fmtIdx + 1]).toBe('json');
  });

  it('handles JSON with extra fields (forward compat)', async () => {
    const { runCli } = createMockCli({
      stdout: validJsonOutput({
        session_id: 'abc123',
        new_future_field: 'some value',
        cost_usd: 0.5
      })
    });

    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.result).toBe('Implementation complete');
    expect(result.isError).toBe(false);
  });

  it('handles JSON with only required fields', async () => {
    const { runCli } = createMockCli({
      stdout: JSON.stringify({
        result: 'Done',
        is_error: false,
        num_turns: 3,
        duration_ms: 1500
      })
    });

    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.result).toBe('Done');
    expect(result.turnCount).toBe(3);
    expect(result.durationMs).toBe(1500);
  });

  it('falls back when JSON is missing required fields', async () => {
    const { runCli } = createMockCli({
      stdout: JSON.stringify({ result: 'partial' })
    });

    const result = await runAgentSession(baseConfig, { runCli });

    // Falls back to raw stdout since schema validation fails
    expect(result.result).toContain('partial');
    expect(result.turnCount).toBe(0);
  });

  it('handles non-zero exit code with valid JSON', async () => {
    const { runCli } = createMockCli({
      stdout: validJsonOutput({ is_error: true, result: 'Agent failed' }),
      exitCode: 1
    });

    const result = await runAgentSession(baseConfig, { runCli });

    expect(result.isError).toBe(true);
    expect(result.result).toBe('Agent failed');
  });
});

describe('AgentSessionError', () => {
  it('has code, remediation, and name', () => {
    const error = new AgentSessionError(
      'CLI not found',
      'AGENT_NOT_FOUND',
      'Install Claude Code'
    );

    expect(error.message).toBe('CLI not found');
    expect(error.code).toBe('AGENT_NOT_FOUND');
    expect(error.remediation).toBe('Install Claude Code');
    expect(error.name).toBe('AgentSessionError');
    expect(error).toBeInstanceOf(Error);
  });

  it('supports all error codes', () => {
    const notFound = new AgentSessionError('a', 'AGENT_NOT_FOUND', 'b');
    const timeout = new AgentSessionError('a', 'AGENT_TIMEOUT', 'b');
    const failed = new AgentSessionError('a', 'AGENT_FAILED', 'b');

    expect(notFound.code).toBe('AGENT_NOT_FOUND');
    expect(timeout.code).toBe('AGENT_TIMEOUT');
    expect(failed.code).toBe('AGENT_FAILED');
  });
});

describe('constants', () => {
  it('exports sensible defaults', () => {
    expect(DEFAULT_ALLOWED_TOOLS).toEqual([
      'Bash',
      'Read',
      'Edit',
      'Write',
      'Glob',
      'Grep'
    ]);
    expect(DEFAULT_MAX_TURNS).toBe(80);
    expect(DEFAULT_TIMEOUT_MS).toBe(30 * 60 * 1000);
  });
});
