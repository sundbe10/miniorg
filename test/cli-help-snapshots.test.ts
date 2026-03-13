import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type CliRunResult = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

const CLI_TIMEOUT_MS = 15_000;
const HELP_SNAPSHOT_DIRECTORY = join(process.cwd(), 'docs', 'help');

async function runCli(args: string[]): Promise<CliRunResult> {
  return await new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'tsx', 'src/cli.ts', ...args], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        COLUMNS: '80',
        FORCE_COLOR: '0'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.end();

    const timeoutId = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`CLI command timed out: miniorg ${args.join(' ')}`));
    }, CLI_TIMEOUT_MS);

    child.on('error', (error) => {
      clearTimeout(timeoutId);
      reject(error);
    });

    child.on('close', (exitCode, signal) => {
      clearTimeout(timeoutId);
      resolve({
        exitCode,
        signal,
        stdout,
        stderr
      });
    });
  });
}

describe('CLI help snapshots', () => {
  const snapshotCases: Array<{ args: string[]; file: string }> = [
    { args: ['--help'], file: 'miniorg-help.txt' },
    { args: ['plan', '--help'], file: 'miniorg-plan-help.txt' },
    { args: ['init', '--help'], file: 'miniorg-init-help.txt' },
    { args: ['config', '--help'], file: 'miniorg-config-help.txt' },
    { args: ['doctor', '--help'], file: 'miniorg-doctor-help.txt' }
  ];

  for (const snapshotCase of snapshotCases) {
    it(`matches ${snapshotCase.file}`, async () => {
      const expected = await readFile(
        join(HELP_SNAPSHOT_DIRECTORY, snapshotCase.file),
        'utf8'
      );
      const result = await runCli(snapshotCase.args);

      expect(result.exitCode).toBe(0);
      expect(result.signal).toBeNull();
      expect(result.stderr).toBe('');
      expect(result.stdout).toBe(expected);
    });
  }
});
