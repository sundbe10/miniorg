import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GLOBAL_CONFIG_SCHEMA_VERSION } from '../src/config/globalConfig.js';
import { runInitCommand } from '../src/initCommand.js';

describe('runInitCommand', () => {
  let tempDirectory = '';

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), 'miniorg-init-command-'));
  });

  afterEach(async () => {
    await rm(tempDirectory, { recursive: true, force: true });
  });

  it('creates config file when none exists', async () => {
    const configPath = join(tempDirectory, 'config.json');
    const output = new PassThrough();
    let capturedOutput = '';
    output.on('data', (chunk: Buffer | string) => {
      capturedOutput += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    });

    const result = await runInitCommand({ configPath, output });

    expect(result.created).toBe(true);
    expect(result.path).toBe(configPath);
    expect(capturedOutput).toContain('Global config created');

    const persisted = JSON.parse(await readFile(configPath, 'utf8')) as {
      version: number;
      values: Record<string, unknown>;
    };
    expect(persisted.version).toBe(GLOBAL_CONFIG_SCHEMA_VERSION);
    expect(persisted.values).toEqual({});
  });

  it('reports existing config without modification', async () => {
    const configPath = join(tempDirectory, 'config.json');
    await writeFile(
      configPath,
      JSON.stringify(
        {
          version: GLOBAL_CONFIG_SCHEMA_VERSION,
          updatedAt: '2026-03-06T00:00:00.000Z',
          values: { SOME_KEY: 'some-value' }
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    const output = new PassThrough();
    let capturedOutput = '';
    output.on('data', (chunk: Buffer | string) => {
      capturedOutput += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    });

    const result = await runInitCommand({ configPath, output });

    expect(result.created).toBe(false);
    expect(capturedOutput).toContain('already exists');

    const persisted = JSON.parse(await readFile(configPath, 'utf8')) as {
      values: Record<string, unknown>;
    };
    expect(persisted.values.SOME_KEY).toBe('some-value');
  });
});
