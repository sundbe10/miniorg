import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GLOBAL_CONFIG_SCHEMA_VERSION } from '../src/config/globalConfig.js';

type CliRunResult = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

const CLI_TIMEOUT_MS = 15_000;

async function runCli(args: string[]): Promise<CliRunResult> {
  return await new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'tsx', 'src/cli.ts', ...args], {
      cwd: process.cwd(),
      env: process.env,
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

function createConfigContent(values: Record<string, string>): string {
  return `${JSON.stringify(
    {
      version: GLOBAL_CONFIG_SCHEMA_VERSION,
      updatedAt: '2026-03-06T00:00:00.000Z',
      values
    },
    null,
    2
  )}\n`;
}

describe('miniorg doctor command', () => {
  let tempDirectory = '';

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), 'miniorg-doctor-cli-'));
  });

  afterEach(async () => {
    await rm(tempDirectory, { recursive: true, force: true });
  });

  it('runs doctor checks and produces summary output', async () => {
    const configPath = join(tempDirectory, 'config.json');
    await writeFile(configPath, createConfigContent({}), 'utf8');

    const result = await runCli(['doctor', '--config-path', configPath]);

    expect(result.signal).toBeNull();
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('[DOCTOR]');
    expect(result.stdout).toContain('Claude CLI');
    expect(result.stdout).toContain('[DOCTOR] PASS Config readability');
    expect(result.stdout).toContain('[SUMMARY]');
    expect(result.stdout).toMatch(/Doctor checks completed: \d+ PASS, \d+ WARN, \d+ FAIL/);
  });

  it('reports config readability failure for corrupt config', async () => {
    const configPath = join(tempDirectory, 'config.json');
    await writeFile(configPath, '{invalid json}', 'utf8');

    const result = await runCli(['doctor', '--config-path', configPath]);

    expect(result.exitCode).toBe(1);
    expect(result.signal).toBeNull();
    expect(result.stdout).toContain('[DOCTOR] FAIL Config readability');
    expect(result.stdout).toContain('[SUMMARY] FAIL');
  });

  it('treats missing config as passing (config is optional)', async () => {
    const configPath = join(tempDirectory, 'nonexistent.json');

    const result = await runCli(['doctor', '--config-path', configPath]);

    expect(result.signal).toBeNull();
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('[DOCTOR] PASS Config readability');
  });
});
