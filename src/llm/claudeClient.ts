import { spawn, type ChildProcess } from 'node:child_process';
import type { LlmClient, GenerateStructuredInput, GenerateStructuredOutput } from './client.js';
import { AgentSessionError } from '../agent/session.js';

const CLAUDE_PROVIDER = 'claude-cli';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

export type ClaudeCliOutput = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type ClaudeRunCliFn = (
  prompt: string,
  args: string[],
  timeoutMs: number
) => Promise<ClaudeCliOutput>;

export type ClaudeLlmClientDeps = {
  runCli?: ClaudeRunCliFn;
};

function extractJsonFromText(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  if (fenceMatch?.[1] !== undefined) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function isClaudeCliEnvelope(record: Record<string, unknown>): boolean {
  return 'type' in record && 'is_error' in record;
}

function parseClaudeJsonOutput(
  stdout: string
): { result: string | null; isError: boolean; isEnvelope: boolean } | undefined {
  try {
    const json: unknown = JSON.parse(stdout);
    if (typeof json !== 'object' || json === null) return undefined;
    const record = json as Record<string, unknown>;
    if (!isClaudeCliEnvelope(record)) return undefined;
    const isError = typeof record.is_error === 'boolean' ? record.is_error : false;
    if (typeof record.result === 'string') {
      return { result: record.result, isError, isEnvelope: true };
    }
    return { result: null, isError, isEnvelope: true };
  } catch {
    return undefined;
  }
}

function defaultRunCli(
  prompt: string,
  args: string[],
  timeoutMs: number
): Promise<ClaudeCliOutput> {
  return new Promise<ClaudeCliOutput>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn('claude', args, {
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        reject(
          new AgentSessionError(
            'Claude CLI not found. Install Claude Code or ensure "claude" is on your PATH.',
            'AGENT_NOT_FOUND',
            'Install Claude Code: https://docs.anthropic.com/en/docs/claude-code'
          )
        );
        return;
      }
      reject(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(
          new AgentSessionError(
            `Structured output timed out after ${timeoutMs}ms`,
            'AGENT_TIMEOUT',
            'Check Claude CLI availability and network connectivity.'
          )
        );
      }
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += String(chunk);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (error.code === 'ENOENT') {
        reject(
          new AgentSessionError(
            'Claude CLI not found. Install Claude Code or ensure "claude" is on your PATH.',
            'AGENT_NOT_FOUND',
            'Install Claude Code: https://docs.anthropic.com/en/docs/claude-code'
          )
        );
        return;
      }

      reject(
        new AgentSessionError(
          `Structured output failed: ${error.message}`,
          'AGENT_FAILED',
          'Check Claude CLI installation and authentication.'
        )
      );
    });

    child.on('close', (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });

    child.stdin?.write(prompt);
    child.stdin?.end();
  });
}

export function createClaudeLlmClient(
  deps: ClaudeLlmClientDeps = {}
): LlmClient {
  const runCli = deps.runCli ?? defaultRunCli;

  return {
    async generateStructured(
      input: GenerateStructuredInput
    ): Promise<GenerateStructuredOutput> {
      const prompt = [input.systemPrompt, '', input.userPrompt].join('\n');
      const args = ['-p', '--output-format', 'json', '--max-turns', '2'];

      const { stdout, exitCode } = await runCli(
        prompt,
        args,
        DEFAULT_TIMEOUT_MS
      );

      // Try structured Claude JSON output first
      const parsed = parseClaudeJsonOutput(stdout);
      if (parsed !== undefined) {
        if (parsed.isError) {
          const errorDetail = parsed.result ?? 'unknown error';
          throw new Error(`Claude CLI returned an error: ${errorDetail}`);
        }
        if (parsed.result !== null) {
          return {
            provider: CLAUDE_PROVIDER,
            model: 'claude',
            rawOutput: extractJsonFromText(parsed.result),
            usage: { inputTokens: null, outputTokens: null, totalTokens: null }
          };
        }
        // Envelope recognized but result is null/missing — treat as no output
        throw new AgentSessionError(
          `Claude CLI produced no output (exit code ${exitCode})`,
          'AGENT_FAILED',
          'Check Claude CLI authentication and try running "claude -p test" manually.'
        );
      }

      // Fallback: treat raw stdout as the result (non-envelope format)
      const trimmed = stdout.trim();
      if (trimmed.length > 0) {
        return {
          provider: CLAUDE_PROVIDER,
          model: 'claude',
          rawOutput: extractJsonFromText(trimmed),
          usage: { inputTokens: null, outputTokens: null, totalTokens: null }
        };
      }

      throw new AgentSessionError(
        `Claude CLI produced no output (exit code ${exitCode})`,
        'AGENT_FAILED',
        'Check Claude CLI authentication and try running "claude -p test" manually.'
      );
    }
  };
}
