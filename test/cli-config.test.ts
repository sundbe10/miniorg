import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

describe('miniorg config command', () => {
  let tempDirectory = '';

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), 'miniorg-config-cli-'));
  });

  afterEach(async () => {
    await rm(tempDirectory, { recursive: true, force: true });
  });

  it('sets and gets a key', async () => {
    const configPath = join(tempDirectory, 'config.json');

    const setResult = await runCli([
      'config',
      'set',
      'DEFAULT_MAX_TURNS',
      '50',
      '--config-path',
      configPath
    ]);

    expect(setResult.exitCode).toBe(0);
    expect(setResult.signal).toBeNull();
    expect(setResult.stdout).toContain(`Set DEFAULT_MAX_TURNS in global config at "${configPath}"`);

    const getResult = await runCli([
      'config',
      'get',
      'DEFAULT_MAX_TURNS',
      '--config-path',
      configPath
    ]);
    expect(getResult.exitCode).toBe(0);
    expect(getResult.stdout).toContain('[CONFIG] DEFAULT_MAX_TURNS=50');

    const persisted = JSON.parse(await readFile(configPath, 'utf8')) as {
      values: Record<string, string | undefined>;
    };
    expect(persisted.values.DEFAULT_MAX_TURNS).toBe('50');
  });

  it('lists all stored keys', async () => {
    const configPath = join(tempDirectory, 'config.json');
    await writeFile(
      configPath,
      createConfigContent({
        SOME_KEY: 'some-value',
        ANOTHER_KEY: 'another-value'
      }),
      'utf8'
    );

    const listResult = await runCli(['config', 'list', '--config-path', configPath]);
    expect(listResult.exitCode).toBe(0);
    expect(listResult.stdout).toContain('[CONFIG] ANOTHER_KEY=another-value');
    expect(listResult.stdout).toContain('[CONFIG] SOME_KEY=some-value');
  });

  it('reports empty config when no keys stored', async () => {
    const configPath = join(tempDirectory, 'config.json');
    await writeFile(configPath, createConfigContent({}), 'utf8');

    const listResult = await runCli(['config', 'list', '--config-path', configPath]);
    expect(listResult.exitCode).toBe(0);
    expect(listResult.stdout).toContain('No keys stored');
  });

  it('rejects empty value and leaves file unchanged', async () => {
    const configPath = join(tempDirectory, 'config.json');
    const originalContent = createConfigContent({ MY_KEY: 'my-value' });
    await writeFile(configPath, originalContent, 'utf8');

    const result = await runCli([
      'config',
      'set',
      'MY_KEY',
      '   ',
      '--config-path',
      configPath
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Invalid value for MY_KEY');
    const afterContent = await readFile(configPath, 'utf8');
    expect(afterContent).toBe(originalContent);
  });

  it('unsets keys and reports as unset after mutation', async () => {
    const configPath = join(tempDirectory, 'config.json');
    await writeFile(
      configPath,
      createConfigContent({
        KEY_A: 'value-a',
        KEY_B: 'value-b'
      }),
      'utf8'
    );

    const unsetResult = await runCli([
      'config',
      'unset',
      'KEY_B',
      '--config-path',
      configPath
    ]);
    expect(unsetResult.exitCode).toBe(0);
    expect(unsetResult.stdout).toContain(`Unset KEY_B in global config at "${configPath}"`);

    const getResult = await runCli([
      'config',
      'get',
      'KEY_B',
      '--config-path',
      configPath
    ]);
    expect(getResult.exitCode).toBe(0);
    expect(getResult.stdout).toContain('[CONFIG] KEY_B=<unset>');
  });
});
