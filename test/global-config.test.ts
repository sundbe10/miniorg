import { access, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GLOBAL_CONFIG_SCHEMA_VERSION,
  GlobalConfigError,
  readGlobalConfig,
  resolveGlobalConfigPath,
  writeGlobalConfig
} from '../src/config/globalConfig.js';

describe('global config helpers', () => {
  const createdPaths: string[] = [];

  afterEach(async () => {
    await Promise.all(
      createdPaths.splice(0).map(async (path) => {
        await rm(path, { recursive: true, force: true });
      })
    );
  });

  it('reads valid config and preserves unknown future-safe fields', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-valid`);
    createdPaths.push(root);

    const configPath = join(root, 'config.json');
    await mkdir(root, { recursive: true });
    await writeFile(
      configPath,
      `${JSON.stringify(
        {
          version: GLOBAL_CONFIG_SCHEMA_VERSION,
          updatedAt: '2026-03-06T00:00:00.000Z',
          values: {
            DEFAULT_MAX_TURNS: '50',
            FAIL_STRATEGY: 'abort',
            FUTURE_VALUE: {
              nested: true
            }
          },
          futureTopLevelField: {
            enabled: true
          }
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    const result = await readGlobalConfig({ configPath });

    expect(result.created).toBe(false);
    expect(result.config.values.DEFAULT_MAX_TURNS).toBe('50');
    expect(result.config.values.FAIL_STRATEGY).toBe('abort');
    expect(result.config.values.FUTURE_VALUE).toEqual({ nested: true });
    expect((result.config as Record<string, unknown>).futureTopLevelField).toEqual({
      enabled: true
    });
  });

  it('bootstraps config when file is missing', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-bootstrap`);
    createdPaths.push(root);
    const configPath = join(root, 'config.json');

    const result = await readGlobalConfig({ configPath });

    expect(result.created).toBe(true);
    expect(result.config.version).toBe(GLOBAL_CONFIG_SCHEMA_VERSION);
    expect(result.config.values).toEqual({});

    await expect(access(configPath)).resolves.toBeUndefined();
    const persisted = JSON.parse(await readFile(configPath, 'utf8')) as {
      version: number;
      values: Record<string, unknown>;
      updatedAt: string;
    };
    expect(persisted.version).toBe(GLOBAL_CONFIG_SCHEMA_VERSION);
    expect(persisted.values).toEqual({});
    expect(typeof persisted.updatedAt).toBe('string');

    if (process.platform !== 'win32') {
      const configStats = await stat(configPath);
      expect(configStats.mode & 0o777).toBe(0o600);
    }
  });

  it('returns deterministic remediation errors for invalid JSON and schema mismatches', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-invalid`);
    createdPaths.push(root);
    const invalidJsonPath = join(root, 'invalid.json');
    const wrongVersionPath = join(root, 'wrong-version.json');

    await mkdir(root, { recursive: true });
    await writeFile(invalidJsonPath, '{"version":1,', 'utf8');
    await writeFile(
      wrongVersionPath,
      `${JSON.stringify(
        {
          version: 2,
          updatedAt: '2026-03-06T00:00:00.000Z',
          values: {}
        },
        null,
        2
      )}\n`,
      'utf8'
    );

    await expect(readGlobalConfig({ configPath: invalidJsonPath })).rejects.toMatchObject({
      name: 'GlobalConfigError',
      code: 'GLOBAL_CONFIG_INVALID_JSON',
      message: expect.stringContaining('Run `miniorg init`')
    });

    await expect(readGlobalConfig({ configPath: wrongVersionPath })).rejects.toMatchObject({
      name: 'GlobalConfigError',
      code: 'GLOBAL_CONFIG_SCHEMA_VERSION_MISMATCH',
      message: expect.stringContaining('expected 1, received 2')
    });
  });

  it('resolves a cross-platform config path strategy', () => {
    const linuxPath = resolveGlobalConfigPath({
      platform: 'linux',
      env: {
        XDG_CONFIG_HOME: '/tmp/xdg-home'
      } as NodeJS.ProcessEnv,
      homeDir: '/tmp/home'
    });
    const windowsPath = resolveGlobalConfigPath({
      platform: 'win32',
      env: {
        APPDATA: 'C:\\Users\\Test\\AppData\\Roaming'
      } as NodeJS.ProcessEnv,
      homeDir: 'C:\\Users\\Test'
    });
    const fallbackPath = resolveGlobalConfigPath({
      platform: 'linux',
      env: {} as NodeJS.ProcessEnv,
      homeDir: '/tmp/home'
    });

    expect(linuxPath).toBe('/tmp/xdg-home/miniorg/config.json');
    expect(windowsPath.replace(/\\/g, '/')).toBe(
      'C:/Users/Test/AppData/Roaming/miniorg/config.json'
    );
    expect(fallbackPath).toBe('/tmp/home/.config/miniorg/config.json');
  });

  it('writes validated config and updates timestamp', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-write`);
    createdPaths.push(root);
    const configPath = join(root, 'config.json');

    const writeResult = await writeGlobalConfig(
      {
        version: GLOBAL_CONFIG_SCHEMA_VERSION,
        updatedAt: '2025-01-01T00:00:00.000Z',
        values: {
          DEFAULT_MAX_TURNS: '50',
          FUTURE_VALUE: 123
        },
        futureTopLevelField: 'preserve-me'
      },
      { configPath, now: new Date('2026-03-06T12:00:00.000Z') }
    );

    expect(writeResult.config.updatedAt).toBe('2026-03-06T12:00:00.000Z');
    expect(writeResult.config.values.FUTURE_VALUE).toBe(123);
    expect((writeResult.config as Record<string, unknown>).futureTopLevelField).toBe(
      'preserve-me'
    );

    const persisted = JSON.parse(await readFile(configPath, 'utf8')) as {
      updatedAt: string;
      values: Record<string, unknown>;
    };
    expect(persisted.updatedAt).toBe('2026-03-06T12:00:00.000Z');
    expect(persisted.values.FUTURE_VALUE).toBe(123);

    if (process.platform !== 'win32') {
      const configStats = await stat(configPath);
      expect(configStats.mode & 0o777).toBe(0o600);
    }
  });

  it('surfaces actionable error when secure permission hardening fails', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-permission-failure`);
    createdPaths.push(root);
    const configPath = join(root, 'config.json');
    const secret = 'sk-test-secret-value';
    const permissionError = Object.assign(new Error('operation not permitted'), {
      code: 'EPERM'
    });

    let thrownError: unknown;
    try {
      await writeGlobalConfig(
        {
          version: GLOBAL_CONFIG_SCHEMA_VERSION,
          updatedAt: '2026-03-06T00:00:00.000Z',
          values: {
            SECRET_VALUE: secret
          }
        },
        {
          configPath,
          platform: 'linux',
          setFileMode: async () => {
            throw permissionError;
          }
        }
      );
    } catch (error: unknown) {
      thrownError = error;
    }

    expect(thrownError).toBeInstanceOf(GlobalConfigError);
    const typedError = thrownError as GlobalConfigError;
    expect(typedError.code).toBe('GLOBAL_CONFIG_IO_ERROR');
    expect(typedError.message).toContain('permission hardening failed');
    expect(typedError.message).toContain('chmod 600');
    expect(typedError.message).not.toContain(secret);
  });

  it('continues when permission hardening is unsupported', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-permission-unsupported`);
    createdPaths.push(root);
    const configPath = join(root, 'config.json');

    const writeResult = await writeGlobalConfig(
      {
        version: GLOBAL_CONFIG_SCHEMA_VERSION,
        updatedAt: '2026-03-06T00:00:00.000Z',
        values: {
          DEFAULT_MAX_TURNS: '50'
        }
      },
      {
        configPath,
        platform: 'linux',
        setFileMode: async () => {
          throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' });
        }
      }
    );

    expect(writeResult.path).toBe(configPath);
    await expect(access(configPath)).resolves.toBeUndefined();
  });

  it('throws structured not-found errors when bootstrap is disabled', async () => {
    const root = join(tmpdir(), `miniorg-global-config-${Date.now()}-missing`);
    createdPaths.push(root);
    const configPath = join(root, 'config.json');

    let thrownError: unknown;
    try {
      await readGlobalConfig({ configPath, bootstrapIfMissing: false });
    } catch (error) {
      thrownError = error;
    }

    expect(thrownError).toBeInstanceOf(GlobalConfigError);
    const typedError = thrownError as GlobalConfigError;
    expect(typedError.code).toBe('GLOBAL_CONFIG_NOT_FOUND');
    expect(typedError.message).toContain('Run `miniorg init`');
  });
});
