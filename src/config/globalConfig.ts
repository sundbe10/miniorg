import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';

export const GLOBAL_CONFIG_SCHEMA_VERSION = 1 as const;
const GLOBAL_CONFIG_FILE_NAME = 'config.json';
const GLOBAL_CONFIG_DIRECTORY_NAME = 'miniorg';
const WINDOWS_CONFIG_FALLBACK_SEGMENTS = ['AppData', 'Roaming', GLOBAL_CONFIG_DIRECTORY_NAME] as const;
const RESTRICTIVE_CONFIG_FILE_MODE = 0o600;
const UNSUPPORTED_PERMISSION_ENFORCEMENT_ERROR_CODES = new Set([
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP'
]);

const GlobalConfigValuesSchema = z.object({}).passthrough();

export const GlobalConfigSchema = z
  .object({
    version: z.literal(GLOBAL_CONFIG_SCHEMA_VERSION),
    updatedAt: z.string().datetime({ offset: true }),
    values: GlobalConfigValuesSchema
  })
  .passthrough();

export type GlobalConfig = z.infer<typeof GlobalConfigSchema>;

export type GlobalConfigPathOptions = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
};

type SetFileModeFn = (path: string, mode: number) => Promise<void>;

export type ReadGlobalConfigOptions = GlobalConfigPathOptions & {
  configPath?: string;
  bootstrapIfMissing?: boolean;
  setFileMode?: SetFileModeFn;
};

export type WriteGlobalConfigOptions = GlobalConfigPathOptions & {
  configPath?: string;
  now?: Date;
  setFileMode?: SetFileModeFn;
};

export type GlobalConfigReadResult = {
  path: string;
  config: GlobalConfig;
  created: boolean;
};

export type GlobalConfigWriteResult = {
  path: string;
  config: GlobalConfig;
};

export type GlobalConfigErrorCode =
  | 'GLOBAL_CONFIG_NOT_FOUND'
  | 'GLOBAL_CONFIG_INVALID_JSON'
  | 'GLOBAL_CONFIG_SCHEMA_VERSION_MISMATCH'
  | 'GLOBAL_CONFIG_SCHEMA_VALIDATION_FAILED'
  | 'GLOBAL_CONFIG_IO_ERROR';

export class GlobalConfigError extends Error {
  readonly code: GlobalConfigErrorCode;
  readonly configPath: string;
  readonly remediationSteps: string[];

  constructor(
    code: GlobalConfigErrorCode,
    configPath: string,
    message: string,
    remediationSteps: string[]
  ) {
    super(message);
    this.name = 'GlobalConfigError';
    this.code = code;
    this.configPath = configPath;
    this.remediationSteps = remediationSteps;
  }
}

function readEnvironmentVariable(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const value = env[name];
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveGlobalConfigPath(options: GlobalConfigPathOptions = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDirectory = options.homeDir ?? homedir();

  if (platform === 'win32') {
    const appDataDirectory = readEnvironmentVariable('APPDATA', env);
    const baseDirectory =
      appDataDirectory !== undefined
        ? join(appDataDirectory, GLOBAL_CONFIG_DIRECTORY_NAME)
        : join(homeDirectory, ...WINDOWS_CONFIG_FALLBACK_SEGMENTS);
    return join(baseDirectory, GLOBAL_CONFIG_FILE_NAME);
  }

  const xdgConfigHome = readEnvironmentVariable('XDG_CONFIG_HOME', env);
  const baseDirectory = xdgConfigHome ?? join(homeDirectory, '.config');
  return join(baseDirectory, GLOBAL_CONFIG_DIRECTORY_NAME, GLOBAL_CONFIG_FILE_NAME);
}

function createDefaultGlobalConfig(now: Date = new Date()): GlobalConfig {
  return {
    version: GLOBAL_CONFIG_SCHEMA_VERSION,
    updatedAt: now.toISOString(),
    values: {}
  };
}

function asGlobalConfigError(error: unknown): GlobalConfigError | undefined {
  return error instanceof GlobalConfigError ? error : undefined;
}

function formatRemediation(remediationSteps: string[]): string {
  return remediationSteps.join(' ');
}

function createInvalidJsonError(configPath: string): GlobalConfigError {
  const remediationSteps = [
    `Move the invalid file at "${configPath}" to a backup (for example "${configPath}.bak").`,
    'Run `miniorg init` to regenerate a valid config file.'
  ];

  return new GlobalConfigError(
    'GLOBAL_CONFIG_INVALID_JSON',
    configPath,
    `MiniOrg global config is not valid JSON at "${configPath}". ${formatRemediation(remediationSteps)}`,
    remediationSteps
  );
}

function createSchemaVersionMismatchError(configPath: string, version: unknown): GlobalConfigError {
  const observedVersion = typeof version === 'number' ? String(version) : 'unknown';
  const remediationSteps = [
    'Upgrade MiniOrg if you are running an older CLI.',
    `If the file is stale, move "${configPath}" to a backup and run \`miniorg init\`.`
  ];

  return new GlobalConfigError(
    'GLOBAL_CONFIG_SCHEMA_VERSION_MISMATCH',
    configPath,
    `MiniOrg global config schema version mismatch at "${configPath}": expected ${GLOBAL_CONFIG_SCHEMA_VERSION}, received ${observedVersion}. ${formatRemediation(remediationSteps)}`,
    remediationSteps
  );
}

function createSchemaValidationError(
  configPath: string,
  details: string[]
): GlobalConfigError {
  const remediationSteps = [
    `Fix the config schema errors in "${configPath}" or move it to "${configPath}.bak".`,
    'Run `miniorg init` to regenerate a valid config file.'
  ];

  return new GlobalConfigError(
    'GLOBAL_CONFIG_SCHEMA_VALIDATION_FAILED',
    configPath,
    `MiniOrg global config failed schema validation at "${configPath}": ${details.join('; ')}. ${formatRemediation(remediationSteps)}`,
    remediationSteps
  );
}

function createIoError(configPath: string, error: Error): GlobalConfigError {
  const remediationSteps = [
    `Verify read/write permissions for "${configPath}" and its parent directory.`,
    'Retry the command after fixing filesystem permissions.'
  ];

  return new GlobalConfigError(
    'GLOBAL_CONFIG_IO_ERROR',
    configPath,
    `MiniOrg global config I/O error at "${configPath}": ${error.message}. ${formatRemediation(remediationSteps)}`,
    remediationSteps
  );
}

function createPermissionEnforcementError(configPath: string, error: Error): GlobalConfigError {
  const remediationSteps = [
    `Restrict permissions manually with \`chmod 600 "${configPath}"\` (or platform equivalent).`,
    `Verify ownership and write permissions for "${configPath}" and retry the command.`
  ];

  return new GlobalConfigError(
    'GLOBAL_CONFIG_IO_ERROR',
    configPath,
    `MiniOrg global config permission hardening failed at "${configPath}": ${error.message}. ${formatRemediation(remediationSteps)}`,
    remediationSteps
  );
}

function isErrorWithCode(
  error: unknown
): error is NodeJS.ErrnoException & {
  code: string;
} {
  return typeof error === 'object' && error !== null && 'code' in error;
}

function isUnsupportedPermissionEnforcementError(error: unknown): boolean {
  return isErrorWithCode(error) && UNSUPPORTED_PERMISSION_ENFORCEMENT_ERROR_CODES.has(error.code);
}

function parseGlobalConfig(rawContent: string, configPath: string): GlobalConfig {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawContent) as unknown;
  } catch {
    throw createInvalidJsonError(configPath);
  }

  if (typeof parsedJson === 'object' && parsedJson !== null && 'version' in parsedJson) {
    const version = (parsedJson as { version?: unknown }).version;
    if (version !== GLOBAL_CONFIG_SCHEMA_VERSION) {
      throw createSchemaVersionMismatchError(configPath, version);
    }
  }

  const parsed = GlobalConfigSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    });
    throw createSchemaValidationError(configPath, details);
  }

  return parsed.data;
}

async function enforceRestrictedConfigFilePermissions(
  configPath: string,
  platform: NodeJS.Platform,
  setFileMode: SetFileModeFn
): Promise<void> {
  if (platform === 'win32') {
    return;
  }

  try {
    await setFileMode(configPath, RESTRICTIVE_CONFIG_FILE_MODE);
  } catch (error: unknown) {
    if (isUnsupportedPermissionEnforcementError(error)) {
      return;
    }

    if (error instanceof Error) {
      throw createPermissionEnforcementError(configPath, error);
    }

    throw error;
  }
}

async function writeConfigFile(
  configPath: string,
  config: GlobalConfig,
  platform: NodeJS.Platform,
  setFileMode: SetFileModeFn
): Promise<void> {
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
    encoding: 'utf8',
    mode: RESTRICTIVE_CONFIG_FILE_MODE
  });
  await enforceRestrictedConfigFilePermissions(configPath, platform, setFileMode);
}

export async function readGlobalConfig(
  options: ReadGlobalConfigOptions = {}
): Promise<GlobalConfigReadResult> {
  const configPath = options.configPath ?? resolveGlobalConfigPath(options);
  const bootstrapIfMissing = options.bootstrapIfMissing ?? true;
  const platform = options.platform ?? process.platform;
  const setFileMode = options.setFileMode ?? chmod;

  let rawContent: string;
  try {
    rawContent = await readFile(configPath, 'utf8');
  } catch (error: unknown) {
    if (isErrorWithCode(error) && error.code === 'ENOENT') {
      if (!bootstrapIfMissing) {
        const remediationSteps = [
          'Run `miniorg init` to create the global config file.',
          `Expected config path: "${configPath}".`
        ];
        throw new GlobalConfigError(
          'GLOBAL_CONFIG_NOT_FOUND',
          configPath,
          `MiniOrg global config was not found at "${configPath}". ${formatRemediation(remediationSteps)}`,
          remediationSteps
        );
      }

      const config = createDefaultGlobalConfig();
      await writeConfigFile(configPath, config, platform, setFileMode);
      return {
        path: configPath,
        config,
        created: true
      };
    }

    if (error instanceof Error) {
      throw createIoError(configPath, error);
    }

    throw error;
  }

  return {
    path: configPath,
    config: parseGlobalConfig(rawContent, configPath),
    created: false
  };
}

export async function writeGlobalConfig(
  config: GlobalConfig,
  options: WriteGlobalConfigOptions = {}
): Promise<GlobalConfigWriteResult> {
  const configPath = options.configPath ?? resolveGlobalConfigPath(options);
  const platform = options.platform ?? process.platform;
  const setFileMode = options.setFileMode ?? chmod;
  const nextConfigCandidate = {
    ...config,
    updatedAt: (options.now ?? new Date()).toISOString()
  };
  const parsed = GlobalConfigSchema.safeParse(nextConfigCandidate);

  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    });
    throw createSchemaValidationError(configPath, details);
  }

  try {
    await writeConfigFile(configPath, parsed.data, platform, setFileMode);
  } catch (error: unknown) {
    const knownError = asGlobalConfigError(error);
    if (knownError !== undefined) {
      throw knownError;
    }

    if (error instanceof Error) {
      throw createIoError(configPath, error);
    }

    throw error;
  }

  return {
    path: configPath,
    config: parsed.data
  };
}
