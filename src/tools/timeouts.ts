import { execFileSync, type ChildProcess } from 'node:child_process';

export const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
export const DEFAULT_PHASE_TIMEOUT_MS = 900_000;

export type ExecutionTimeoutScope = 'command' | 'phase';

export type ExecutionTimeoutDiagnostics = {
  code: 'EXECUTION_TIMEOUT';
  scope: ExecutionTimeoutScope;
  target: string;
  timeoutMs: number;
  elapsedMs: number;
  startedAt: string;
  remediation: string;
  cwd?: string;
  pid?: number;
  runId?: string;
  iteration?: number;
};

function defaultRemediation(scope: ExecutionTimeoutScope): string {
  if (scope === 'phase') {
    return 'Increase phase timeout or inspect long-running external dependencies before retrying.';
  }

  return 'Increase command timeout, optimize command runtime, or inspect blocked subprocess state before retrying.';
}

function createTimeoutMessage(diagnostics: ExecutionTimeoutDiagnostics): string {
  const context = JSON.stringify(diagnostics);
  return [
    `Execution timeout in ${diagnostics.scope} "${diagnostics.target}" after ${diagnostics.elapsedMs}ms (limit ${diagnostics.timeoutMs}ms).`,
    `Remediation: ${diagnostics.remediation}`,
    `Diagnostic context: ${context}`
  ].join(' ');
}

export class ExecutionTimeoutError extends Error {
  readonly code = 'EXECUTION_TIMEOUT' as const;
  readonly diagnostics: ExecutionTimeoutDiagnostics;

  constructor(
    input: Omit<ExecutionTimeoutDiagnostics, 'code' | 'remediation'> & {
      remediation?: string;
    }
  ) {
    const diagnostics: ExecutionTimeoutDiagnostics = {
      ...input,
      code: 'EXECUTION_TIMEOUT',
      remediation: input.remediation ?? defaultRemediation(input.scope)
    };
    super(createTimeoutMessage(diagnostics));
    this.name = 'ExecutionTimeoutError';
    this.diagnostics = diagnostics;
  }
}

function readChildPids(parentPid: number): number[] {
  try {
    const output = execFileSync('pgrep', ['-P', String(parentPid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return output
      .split('\n')
      .map((value) => Number(value.trim()))
      .filter((value) => Number.isInteger(value) && value > 0);
  } catch {
    return [];
  }
}

function killPidTree(rootPid: number, visited: Set<number>): void {
  if (visited.has(rootPid)) {
    return;
  }

  visited.add(rootPid);
  const childPids = readChildPids(rootPid);
  for (const childPid of childPids) {
    killPidTree(childPid, visited);
  }

  try {
    process.kill(rootPid, 'SIGKILL');
  } catch {
    // Ignore teardown errors from already-exited processes.
  }
}

export function terminateProcessTree(child: ChildProcess): void {
  const pid = child.pid;

  if (pid === undefined) {
    return;
  }

  if (process.platform !== 'win32') {
    killPidTree(pid, new Set<number>());
    return;
  }

  try {
    child.kill('SIGKILL');
  } catch {
    // Ignore teardown errors from already-exited processes.
  }
}

export function isExecutionTimeoutError(error: unknown): error is ExecutionTimeoutError {
  return error instanceof ExecutionTimeoutError;
}
