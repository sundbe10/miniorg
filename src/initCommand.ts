import { stdout as defaultOutput } from 'node:process';
import {
  GlobalConfigError,
  type GlobalConfigPathOptions,
  readGlobalConfig,
  resolveGlobalConfigPath
} from './config/globalConfig.js';

export type RunInitCommandOptions = GlobalConfigPathOptions & {
  configPath?: string;
  output?: NodeJS.WritableStream;
};

export type InitCommandResult = {
  path: string;
  created: boolean;
};

export async function runInitCommand(
  options: RunInitCommandOptions = {}
): Promise<InitCommandResult> {
  const output = options.output ?? defaultOutput;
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

  const configPathOption =
    options.configPath !== undefined ? { configPath: options.configPath } : {};

  let existed = false;
  try {
    const result = await readGlobalConfig({
      ...pathOptions,
      ...configPathOption,
      bootstrapIfMissing: false
    });
    existed = true;
    output.write(`[SUMMARY] PASS Global config already exists at "${result.path}".\n`);
    return { path: result.path, created: false };
  } catch (error: unknown) {
    if (!(error instanceof GlobalConfigError) || error.code !== 'GLOBAL_CONFIG_NOT_FOUND') {
      throw error;
    }
  }

  if (!existed) {
    const result = await readGlobalConfig({
      ...pathOptions,
      ...configPathOption,
      bootstrapIfMissing: true
    });
    output.write(`[SUMMARY] PASS Global config created at "${result.path}".\n`);
    return { path: result.path, created: true };
  }

  const path = options.configPath ?? resolveGlobalConfigPath(pathOptions);
  return { path, created: false };
}
