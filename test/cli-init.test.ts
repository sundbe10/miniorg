import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

describe('miniorg init command', () => {
  let tempDirectory = '';

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), 'miniorg-init-cli-'));
  });

  afterEach(async () => {
    await rm(tempDirectory, { recursive: true, force: true });
  });

  it('creates a global config file when none exists', async () => {
    const configPath = join(tempDirectory, 'config.json');

    const result = await runCli(['init', '--config-path', configPath]);

    expect(result.exitCode).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.stdout).toContain(`Global config created at "${configPath}"`);

    const persisted = JSON.parse(await readFile(configPath, 'utf8')) as {
      version: number;
      values: Record<string, unknown>;
    };

    expect(persisted.version).toBe(GLOBAL_CONFIG_SCHEMA_VERSION);
    expect(persisted.values).toEqual({});
  });

  it('reports existing config without overwriting', async () => {
    const configPath = join(tempDirectory, 'config.json');
    const existingContent = JSON.stringify(
      {
        version: GLOBAL_CONFIG_SCHEMA_VERSION,
        updatedAt: '2026-03-06T00:00:00.000Z',
        values: { MY_KEY: 'my-value' }
      },
      null,
      2
    ) + '\n';
    await writeFile(configPath, existingContent, 'utf8');

    const result = await runCli(['init', '--config-path', configPath]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Global config already exists at "${configPath}"`);

    const afterContent = await readFile(configPath, 'utf8');
    expect(afterContent).toBe(existingContent);
  });

  it('shows usage in help', async () => {
    const result = await runCli(['init', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: miniorg init [options]');
    expect(result.stdout).toContain('--config-path');
  });
});
