import { spawn } from 'node:child_process';
import { DEFAULT_MAX_OUTPUT_BYTES, GuardrailError, ensurePathWithinWorkspace } from './guardrails.js';
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  ExecutionTimeoutError,
  terminateProcessTree
} from './timeouts.js';

export type GitCommandResult = {
  command: string;
  cwd: string;
  skipped: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  reason?: string;
};

export type GitTools = {
  init: () => Promise<GitCommandResult>;
  status: () => Promise<GitCommandResult>;
  diff: () => Promise<GitCommandResult>;
  add: (paths?: string[]) => Promise<GitCommandResult>;
  commit: (message: string) => Promise<GitCommandResult>;
};

export type CreateGitToolsOptions = {
  workspaceRoot: string;
  cwd?: string;
  enabled: boolean;
  maxOutputBytes?: number;
  timeoutMs?: number;
};

function createSkippedResult(command: string, cwd: string): GitCommandResult {
  return {
    command,
    cwd,
    skipped: true,
    exitCode: 0,
    stdout: '',
    stderr: '',
    reason: 'Git operations skipped because --no-git is set'
  };
}

async function runGitCommand(
  cwd: string,
  args: string[],
  maxOutputBytes: number,
  timeoutMs: number
): Promise<GitCommandResult> {
  return new Promise<GitCommandResult>((resolve, reject) => {
    const startedAtMs = Date.now();
    const child = spawn('git', args, {
      cwd,
      shell: false
    });
    const command = `git ${args.join(' ')}`;
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    let outputLimitExceeded = false;
    let timedOut = false;
    let settled = false;

    const timeoutId = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child);
    }, timeoutMs);
    timeoutId.unref?.();

    const clearTimeoutIfPending = (): void => {
      clearTimeout(timeoutId);
    };

    const rejectOnce = (error: Error): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeoutIfPending();
      reject(error);
    };

    const resolveOnce = (result: GitCommandResult): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeoutIfPending();
      resolve(result);
    };

    const capture = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
      const text = chunk.toString('utf8');
      outputBytes += Buffer.byteLength(text, 'utf8');

      if (outputBytes > maxOutputBytes) {
        outputLimitExceeded = true;
        terminateProcessTree(child);
        return;
      }

      if (stream === 'stdout') {
        stdout += text;
      } else {
        stderr += text;
      }
    };

    child.stdout.on('data', (chunk: Buffer) => capture(chunk, 'stdout'));
    child.stderr.on('data', (chunk: Buffer) => capture(chunk, 'stderr'));
    child.on('error', (error: Error) => {
      if (timedOut) {
        rejectOnce(
          new ExecutionTimeoutError({
            scope: 'command',
            target: command,
            timeoutMs,
            elapsedMs: Date.now() - startedAtMs,
            startedAt: new Date(startedAtMs).toISOString(),
            cwd,
            ...(child.pid !== undefined ? { pid: child.pid } : {})
          })
        );
        return;
      }

      rejectOnce(error);
    });

    child.on('close', (code: number | null) => {
      if (timedOut) {
        rejectOnce(
          new ExecutionTimeoutError({
            scope: 'command',
            target: command,
            timeoutMs,
            elapsedMs: Date.now() - startedAtMs,
            startedAt: new Date(startedAtMs).toISOString(),
            cwd,
            ...(child.pid !== undefined ? { pid: child.pid } : {})
          })
        );
        return;
      }

      if (outputLimitExceeded) {
        rejectOnce(
          new GuardrailError(`Guardrail blocked command "${command}": output exceeded ${maxOutputBytes} bytes`)
        );
        return;
      }

      resolveOnce({
        command,
        cwd,
        skipped: false,
        exitCode: code ?? 1,
        stdout,
        stderr
      });
    });
  });
}

export function createGitTools(options: CreateGitToolsOptions): GitTools {
  const safeCwd = ensurePathWithinWorkspace(options.workspaceRoot, options.cwd ?? '.', 'git command execution');
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;

  const runOrSkip = async (
    command: string,
    args: string[],
    enabled: boolean
  ): Promise<GitCommandResult> => {
    if (!enabled) {
      return createSkippedResult(command, safeCwd);
    }

    return runGitCommand(safeCwd, args, maxOutputBytes, timeoutMs);
  };

  return {
    init: async () => runOrSkip('git init', ['init'], options.enabled),
    status: async () => runOrSkip('git status --short', ['status', '--short'], options.enabled),
    diff: async () => runOrSkip('git diff', ['diff'], options.enabled),
    add: async (paths = ['-A']) => runOrSkip('git add', ['add', ...paths], options.enabled),
    commit: async (message: string) =>
      runOrSkip(
        'git commit -m "<message>" --no-gpg-sign',
        [
          '-c',
          'user.name=MiniOrg Release Bot',
          '-c',
          'user.email=miniorg@example.com',
          'commit',
          '-m',
          message,
          '--no-gpg-sign'
        ],
        options.enabled
      )
  };
}
