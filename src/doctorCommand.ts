import { execFile } from 'node:child_process';
import { stdout as defaultOutput } from 'node:process';
import {
  GlobalConfigError,
  type GlobalConfigPathOptions,
  readGlobalConfig
} from './config/globalConfig.js';

export type DoctorCheckStatus = 'PASS' | 'WARN' | 'FAIL';
export type DoctorRunStatus = 'PASS' | 'FAIL';

export type DoctorCheckResult = {
  name: string;
  status: DoctorCheckStatus;
  message: string;
  remediation: string[];
};

export type RunDoctorCommandResult = {
  status: DoctorRunStatus;
  checks: DoctorCheckResult[];
};

export type ClaudeCliCheckResult = {
  available: boolean;
  version?: string;
};

export type CheckClaudeCliFn = () => Promise<ClaudeCliCheckResult>;

export type RunDoctorCommandOptions = GlobalConfigPathOptions & {
  configPath?: string;
  output?: NodeJS.WritableStream;
  checkClaudeCli?: CheckClaudeCliFn;
};

function formatPathOptions(options: RunDoctorCommandOptions): GlobalConfigPathOptions {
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

function createPassCheck(name: string, message: string): DoctorCheckResult {
  return {
    name,
    status: 'PASS',
    message,
    remediation: []
  };
}

function createWarnOrFailCheck(
  name: string,
  status: 'WARN' | 'FAIL',
  message: string,
  remediation: string[]
): DoctorCheckResult {
  return {
    name,
    status,
    message,
    remediation
  };
}

async function validateConfigReadability(
  options: RunDoctorCommandOptions
): Promise<DoctorCheckResult> {
  const pathOptions = formatPathOptions(options);
  const configPathOption =
    options.configPath !== undefined ? { configPath: options.configPath } : {};

  try {
    const result = await readGlobalConfig({
      ...pathOptions,
      ...configPathOption,
      bootstrapIfMissing: false
    });
    return createPassCheck('Config readability', `Global config is readable at "${result.path}".`);
  } catch (error: unknown) {
    if (error instanceof GlobalConfigError) {
      if (error.code === 'GLOBAL_CONFIG_NOT_FOUND') {
        return createPassCheck(
          'Config readability',
          `No global config found (optional). Expected path: "${error.configPath}".`
        );
      }
      return createWarnOrFailCheck(
        'Config readability',
        'FAIL',
        error.message,
        error.remediationSteps
      );
    }

    const message =
      error instanceof Error ? error.message : 'Unknown error while reading global config.';
    return createWarnOrFailCheck(
      'Config readability',
      'FAIL',
      `Global config readability check failed unexpectedly: ${message}`,
      ['Retry `miniorg doctor` and inspect filesystem and config path inputs.']
    );
  }
}

function writeDoctorCheck(
  output: NodeJS.WritableStream,
  check: DoctorCheckResult
): void {
  output.write(`[DOCTOR] ${check.status} ${check.name}: ${check.message}\n`);
  for (const step of check.remediation) {
    output.write(`[DOCTOR] ACTION ${check.name}: ${step}\n`);
  }
}

function summarizeDoctorChecks(output: NodeJS.WritableStream, checks: DoctorCheckResult[]): DoctorRunStatus {
  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;

  for (const check of checks) {
    if (check.status === 'PASS') {
      passCount += 1;
    } else if (check.status === 'WARN') {
      warnCount += 1;
    } else {
      failCount += 1;
    }
  }

  const status: DoctorRunStatus = failCount === 0 ? 'PASS' : 'FAIL';
  output.write(
    `[SUMMARY] ${status} Doctor checks completed: ${passCount} PASS, ${warnCount} WARN, ${failCount} FAIL.\n`
  );
  return status;
}

async function defaultCheckClaudeCli(): Promise<ClaudeCliCheckResult> {
  return new Promise((resolve) => {
    execFile('claude', ['--version'], { timeout: 5000 }, (error, stdout) => {
      if (error !== null) {
        const err = error as NodeJS.ErrnoException;
        if (err.code === 'ENOENT') {
          resolve({ available: false });
          return;
        }
        // Other error — binary exists but --version failed
        resolve({ available: true });
        return;
      }
      const version = stdout.trim();
      resolve({
        available: true,
        ...(version.length > 0 ? { version } : {})
      });
    });
  });
}

export async function runDoctorCommand(
  options: RunDoctorCommandOptions = {}
): Promise<RunDoctorCommandResult> {
  const output = options.output ?? defaultOutput;
  const checks: DoctorCheckResult[] = [];

  // Claude CLI availability check (required for plan, run, resume)
  const checkClaudeCli = options.checkClaudeCli ?? defaultCheckClaudeCli;
  const claudeResult = await checkClaudeCli();
  if (claudeResult.available) {
    const versionSuffix =
      claudeResult.version !== undefined ? ` (${claudeResult.version})` : '';
    checks.push(
      createPassCheck('Claude CLI', `Claude CLI is available${versionSuffix}.`)
    );
  } else {
    checks.push(
      createWarnOrFailCheck(
        'Claude CLI',
        'FAIL',
        'Claude CLI (claude) not found on PATH.',
        [
          'Install Claude Code: https://docs.anthropic.com/en/docs/claude-code',
          'The plan, run, and resume commands require Claude CLI.'
        ]
      )
    );
  }

  // Config readability check
  checks.push(await validateConfigReadability(options));

  for (const check of checks) {
    writeDoctorCheck(output, check);
  }

  return {
    status: summarizeDoctorChecks(output, checks),
    checks
  };
}
