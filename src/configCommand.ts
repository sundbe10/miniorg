import { stdout as defaultOutput } from 'node:process';
import {
  GLOBAL_CONFIG_SCHEMA_VERSION,
  GlobalConfigError,
  type GlobalConfig,
  type GlobalConfigPathOptions,
  readGlobalConfig,
  resolveGlobalConfigPath,
  writeGlobalConfig
} from './config/globalConfig.js';

type ConfigCommandBaseOptions = GlobalConfigPathOptions & {
  configPath?: string;
  output?: NodeJS.WritableStream;
};

export type RunConfigListCommandOptions = ConfigCommandBaseOptions;

export type RunConfigGetCommandOptions = ConfigCommandBaseOptions & {
  key: string;
};

export type RunConfigSetCommandOptions = ConfigCommandBaseOptions & {
  key: string;
  value: string;
};

export type RunConfigUnsetCommandOptions = ConfigCommandBaseOptions & {
  key: string;
};

type LoadedConfig = {
  config: GlobalConfig;
  path: string;
  existed: boolean;
};

function createEmptyGlobalConfig(): GlobalConfig {
  return {
    version: GLOBAL_CONFIG_SCHEMA_VERSION,
    updatedAt: new Date(0).toISOString(),
    values: {}
  };
}

function formatPathOptions(options: ConfigCommandBaseOptions): GlobalConfigPathOptions {
  const pathOptions: GlobalConfigPathOptions = {};
  if (options.env !== undefined) {
    pathOptions.env = options.env;
  }
  if (options.platform !== undefined) {
    pathOptions.platform = options.platform;
  }
  if (options.homeDir !== undefined) {
    pathOptions.homeDir = options.homeDir;
  }
  return pathOptions;
}

function validateConfigKey(key: string): string {
  const normalized = key.trim();
  if (normalized.length === 0) {
    throw new Error('Config key cannot be empty.');
  }
  return normalized;
}

function validateConfigValue(key: string, rawValue: string): string {
  const normalized = rawValue.trim();
  if (normalized.length === 0) {
    throw new Error(
      `Invalid value for ${key}: value cannot be empty. Use \`miniorg config unset ${key}\` to clear the key.`
    );
  }
  return normalized;
}

function readStoredValue(values: GlobalConfig['values'], key: string): string | undefined {
  const rawValue = values[key];
  if (typeof rawValue !== 'string') {
    return undefined;
  }

  const normalized = rawValue.trim();
  return normalized.length > 0 ? normalized : undefined;
}

async function loadConfigForReadOnly(options: ConfigCommandBaseOptions): Promise<LoadedConfig> {
  const pathOptions = formatPathOptions(options);
  const configPathOption =
    options.configPath !== undefined ? { configPath: options.configPath } : {};

  try {
    const result = await readGlobalConfig({
      ...pathOptions,
      ...configPathOption,
      bootstrapIfMissing: false
    });

    return {
      config: result.config,
      path: result.path,
      existed: true
    };
  } catch (error: unknown) {
    if (error instanceof GlobalConfigError && error.code === 'GLOBAL_CONFIG_NOT_FOUND') {
      return {
        config: createEmptyGlobalConfig(),
        path: options.configPath ?? resolveGlobalConfigPath(pathOptions),
        existed: false
      };
    }

    throw error;
  }
}

export async function runConfigListCommand(
  options: RunConfigListCommandOptions = {}
): Promise<void> {
  const output = options.output ?? defaultOutput;
  const loadedConfig = await loadConfigForReadOnly(options);

  if (!loadedConfig.existed) {
    output.write(
      `[INFO] Global config not found at "${loadedConfig.path}". No keys stored.\n`
    );
    return;
  }

  const keys = Object.keys(loadedConfig.config.values).sort();
  if (keys.length === 0) {
    output.write('[INFO] Global config is empty. No keys stored.\n');
    return;
  }

  for (const key of keys) {
    const storedValue = readStoredValue(loadedConfig.config.values, key);
    if (storedValue !== undefined) {
      output.write(`[CONFIG] ${key}=${storedValue}\n`);
    }
  }
}

export async function runConfigGetCommand(options: RunConfigGetCommandOptions): Promise<void> {
  const output = options.output ?? defaultOutput;
  const key = validateConfigKey(options.key);
  const loadedConfig = await loadConfigForReadOnly(options);
  const storedValue = readStoredValue(loadedConfig.config.values, key);

  if (!loadedConfig.existed) {
    output.write(
      `[INFO] Global config not found at "${loadedConfig.path}". Reporting key state.\n`
    );
  }

  output.write(`[CONFIG] ${key}=${storedValue ?? '<unset>'}\n`);
}

export async function runConfigSetCommand(options: RunConfigSetCommandOptions): Promise<void> {
  const output = options.output ?? defaultOutput;
  const key = validateConfigKey(options.key);
  const value = validateConfigValue(key, options.value);
  const pathOptions = formatPathOptions(options);
  const configPathOption =
    options.configPath !== undefined ? { configPath: options.configPath } : {};
  const readResult = await readGlobalConfig({
    ...pathOptions,
    ...configPathOption
  });
  const currentValue = readStoredValue(readResult.config.values, key);

  if (currentValue === value) {
    output.write(
      `[SUMMARY] PASS ${key} is already set to the requested value at "${readResult.path}".\n`
    );
    return;
  }

  const nextValues = {
    ...readResult.config.values,
    [key]: value
  };

  const writeResult = await writeGlobalConfig(
    {
      ...readResult.config,
      values: nextValues
    },
    {
      ...pathOptions,
      ...configPathOption
    }
  );

  output.write(`[SUMMARY] PASS Set ${key} in global config at "${writeResult.path}".\n`);
}

export async function runConfigUnsetCommand(options: RunConfigUnsetCommandOptions): Promise<void> {
  const output = options.output ?? defaultOutput;
  const key = validateConfigKey(options.key);
  const pathOptions = formatPathOptions(options);
  const configPathOption =
    options.configPath !== undefined ? { configPath: options.configPath } : {};
  const loadedConfig = await loadConfigForReadOnly(options);

  if (!loadedConfig.existed) {
    output.write(
      `[SUMMARY] PASS ${key} is already unset. Global config file does not exist at "${loadedConfig.path}".\n`
    );
    return;
  }

  if (readStoredValue(loadedConfig.config.values, key) === undefined) {
    output.write(
      `[SUMMARY] PASS ${key} is already unset in global config at "${loadedConfig.path}".\n`
    );
    return;
  }

  const nextValues = { ...loadedConfig.config.values };
  delete nextValues[key];

  const writeResult = await writeGlobalConfig(
    {
      ...loadedConfig.config,
      values: nextValues
    },
    {
      ...pathOptions,
      ...configPathOption
    }
  );

  output.write(`[SUMMARY] PASS Unset ${key} in global config at "${writeResult.path}".\n`);
}
