import { spawn, type ChildProcess } from 'node:child_process';
import { z } from 'zod';

export type AgentSessionConfig = {
  prompt: string;
  workspaceRoot: string;
  allowedTools?: string[];
  maxTurns?: number;
  timeoutMs?: number;
};

export type AgentSessionResult = {
  result: string;
  durationMs: number;
  turnCount: number;
  isError: boolean;
};

export type AgentErrorCode = 'AGENT_NOT_FOUND' | 'AGENT_TIMEOUT' | 'AGENT_FAILED';

export class AgentSessionError extends Error {
  readonly code: AgentErrorCode;
  readonly remediation: string;

  constructor(message: string, code: AgentErrorCode, remediation: string) {
    super(message);
    this.name = 'AgentSessionError';
    this.code = code;
    this.remediation = remediation;
  }
}

export type SessionRunner = (
  config: AgentSessionConfig
) => Promise<AgentSessionResult>;

export const DEFAULT_ALLOWED_TOOLS = [
  'Bash',
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep'
];
export const DEFAULT_MAX_TURNS = 80;
export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

// Lenient schema for parsing Claude CLI JSON output.
// Uses .passthrough() instead of strictObject() because we don't control
// the CLI output shape and want forward compatibility with new fields.
const ClaudeOutputSchema = z
  .object({
    result: z.string(),
    is_error: z.boolean(),
    num_turns: z.number().int().min(0),
    duration_ms: z.number().min(0)
  })
  .passthrough();

export type CliOutput = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type RunCliFn = (
  prompt: string,
  args: string[],
  cwd: string,
  timeoutMs: number
) => Promise<CliOutput>;

export type AgentSessionDeps = {
  runCli?: RunCliFn;
};

function defaultRunCli(
  prompt: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<CliOutput> {
  return new Promise<CliOutput>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn('claude', args, {
        cwd,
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
            `Agent session timed out after ${timeoutMs}ms`,
            'AGENT_TIMEOUT',
            'Increase timeoutMs or reduce the scope of the ticket.'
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
          `Agent session failed: ${error.message}`,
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

    // Write prompt to stdin (avoids ARG_MAX limits for long prompts)
    child.stdin?.write(prompt);
    child.stdin?.end();
  });
}

function parseClaudeOutput(
  stdout: string
): z.infer<typeof ClaudeOutputSchema> | undefined {
  try {
    const json: unknown = JSON.parse(stdout);
    const result = ClaudeOutputSchema.safeParse(json);
    if (result.success) {
      return result.data;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function runAgentSession(
  config: AgentSessionConfig,
  deps: AgentSessionDeps = {}
): Promise<AgentSessionResult> {
  const runCli = deps.runCli ?? defaultRunCli;
  const tools = config.allowedTools ?? DEFAULT_ALLOWED_TOOLS;
  const maxTurns = config.maxTurns ?? DEFAULT_MAX_TURNS;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const args = [
    '-p',
    '--output-format',
    'json',
    '--allowedTools',
    tools.join(','),
    '--max-turns',
    String(maxTurns)
  ];

  const startMs = Date.now();
  const { stdout, exitCode } = await runCli(
    config.prompt,
    args,
    config.workspaceRoot,
    timeoutMs
  );
  const fallbackDuration = Date.now() - startMs;

  // Try structured JSON output first
  const parsed = parseClaudeOutput(stdout);
  if (parsed !== undefined) {
    return {
      result: parsed.result,
      durationMs: parsed.duration_ms,
      turnCount: parsed.num_turns,
      isError: parsed.is_error
    };
  }

  // Fallback: treat raw stdout as the result
  const trimmed = stdout.trim();
  if (trimmed.length > 0) {
    return {
      result: trimmed,
      durationMs: fallbackDuration,
      turnCount: 0,
      isError: exitCode !== 0
    };
  }

  throw new AgentSessionError(
    `Agent session produced no output (exit code ${exitCode})`,
    'AGENT_FAILED',
    'Check Claude CLI authentication and try running "claude -p test" manually.'
  );
}
