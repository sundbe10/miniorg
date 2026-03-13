import { spawn } from 'node:child_process';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  GuardrailError,
  ensureCommandAllowed,
  ensurePathWithinWorkspace
} from './guardrails.js';
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  ExecutionTimeoutError,
  terminateProcessTree
} from './timeouts.js';

export type CommandResult = {
  command: string;
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type RunOptions = {
  workspaceRoot?: string;
  maxOutputBytes?: number;
  timeoutMs?: number;
};

export async function run(command: string, cwd: string, options: RunOptions = {}): Promise<CommandResult> {
  const normalizedCommand = ensureCommandAllowed(command);
  const workspaceRoot = options.workspaceRoot ?? cwd;
  const safeCwd = ensurePathWithinWorkspace(workspaceRoot, cwd, 'command execution');
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const [binary, ...args] = normalizedCommand.split(' ');

  if (binary === undefined) {
    throw new GuardrailError('Guardrail blocked command: command cannot be empty');
  }

  return new Promise<CommandResult>((resolve, reject) => {
    const startedAtMs = Date.now();
    const child = spawn(binary, args, {
      cwd: safeCwd,
      shell: false
    });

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

    const resolveOnce = (result: CommandResult): void => {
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
            target: normalizedCommand,
            timeoutMs,
            elapsedMs: Date.now() - startedAtMs,
            startedAt: new Date(startedAtMs).toISOString(),
            cwd: safeCwd,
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
            target: normalizedCommand,
            timeoutMs,
            elapsedMs: Date.now() - startedAtMs,
            startedAt: new Date(startedAtMs).toISOString(),
            cwd: safeCwd,
            ...(child.pid !== undefined ? { pid: child.pid } : {})
          })
        );
        return;
      }

      if (outputLimitExceeded) {
        rejectOnce(
          new GuardrailError(
            `Guardrail blocked command "${normalizedCommand}": output exceeded ${maxOutputBytes} bytes`
          )
        );
        return;
      }

      resolveOnce({
        command: normalizedCommand,
        cwd: safeCwd,
        exitCode: code ?? 1,
        stdout,
        stderr
      });
    });
  });
}
