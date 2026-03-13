import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';

export type RunPhaseState = 'INIT' | 'DONE' | 'FAILED';
export type ToolUsageCounts = Record<string, number>;
export type PhaseTimingStatus = 'RUNNING' | 'PASS' | 'FAIL';
export type ExecutionTimeoutPolicy = {
  commandTimeoutMs: number;
  phaseTimeoutMs: number;
};

export type PhaseTimingRecord = {
  runs: number;
  totalDurationMs: number;
  lastDurationMs: number | null;
  lastStartedAt: string | null;
  lastEndedAt: string | null;
  status: PhaseTimingStatus;
};

export type RunSummaryDetails = {
  projectName: string;
  runCommands: string[];
  producedSoftwareDescription: string;
};

export type RunPaths = {
  root: string;
  workspace: string;
  transcript: string;
  artifacts: string;
  metrics: string;
  summary: string;
};

export type RunContext = {
  runId: string;
  briefPath: string;
  template: string;
  maxIterations: number;
  iteration: number;
  state: RunPhaseState;
  paths: RunPaths;
  gitEnabled: boolean;
  verbose: boolean;
  timeoutPolicy: ExecutionTimeoutPolicy;
  reportDetails: RunSummaryDetails;
  phaseTimings: Record<string, PhaseTimingRecord>;
  toolUsageCounts: ToolUsageCounts;
  commandResults: CommandResultRecord[];
};

export type ArtifactRecord = {
  phase: string;
  agent: string;
  schemaName: string;
  validatedOutput: unknown;
  rawPlan?: string;
  executionTrace?: unknown;
  toolCallTranscript?: unknown;
  guardrailViolations?: unknown;
  evidenceCatalog?: unknown;
  evidenceValidation?: unknown;
  error?: string;
  timestamp: string;
  retryCount: number;
  model?: string;
  usage?: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  };
};

export type CommandResultRecord = {
  phase: string;
  command: string;
  exitCode: number;
  success: boolean;
  stdout: string;
  stderr: string;
  error?: string;
};

type RunContextInitOptions = {
  briefPath: string;
  template: string;
  maxIterations: number;
  gitEnabled: boolean;
  verbose: boolean;
  timeoutPolicy: ExecutionTimeoutPolicy;
  now?: Date;
};

type FinalStatus = 'PASS' | 'FAIL';
type RunStatus = 'RUNNING' | FinalStatus;
type CompletedPhaseTimingStatus = Exclude<PhaseTimingStatus, 'RUNNING'>;

const DEFAULT_MAX_ITERATIONS = 3;
const phaseStartTimes = new WeakMap<RunContext, Map<string, number>>();

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatTimestamp(timestamp: Date): string {
  const year = timestamp.getFullYear();
  const month = pad(timestamp.getMonth() + 1);
  const day = pad(timestamp.getDate());
  const hour = pad(timestamp.getHours());
  const minute = pad(timestamp.getMinutes());
  const second = pad(timestamp.getSeconds());

  return `${year}${month}${day}_${hour}${minute}${second}`;
}

function slugifyBriefPath(briefPath: string): string {
  const filename = basename(briefPath, extname(briefPath)).replace(/^brief[._-]?/i, '');
  const slug = filename
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return slug.length > 0 ? slug : 'run';
}

function titleCaseWords(value: string): string {
  return value
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function deriveProjectNameFromBriefPath(briefPath: string): string {
  const normalized = basename(briefPath, extname(briefPath))
    .replace(/^brief[._-]?/i, '')
    .replace(/[-_.]+/g, ' ')
    .trim();

  return normalized.length > 0 ? titleCaseWords(normalized) : 'Generated Project';
}

function normalizeBriefPathForCommand(briefPath: string): string {
  const relativePath = relative(process.cwd(), briefPath);
  if (relativePath.length === 0 || relativePath.startsWith('..')) {
    return briefPath;
  }

  return relativePath.replaceAll('\\', '/');
}

function createShipRunCommand(options: {
  briefPath: string;
  template: string;
  maxIterations: number;
  verbose: boolean;
  gitEnabled: boolean;
}): string {
  const commandParts = ['node dist/cli.js ship', normalizeBriefPathForCommand(options.briefPath)];
  if (options.template !== 'node-cli') {
    commandParts.push(`--template ${options.template}`);
  }

  if (options.maxIterations !== DEFAULT_MAX_ITERATIONS) {
    commandParts.push(`--max-iterations ${options.maxIterations}`);
  }

  if (options.verbose) {
    commandParts.push('--verbose');
  }

  if (!options.gitEnabled) {
    commandParts.push('--no-git');
  }

  return commandParts.join(' ');
}

function createDefaultRunCommands(options: {
  briefPath: string;
  template: string;
  maxIterations: number;
  verbose: boolean;
  gitEnabled: boolean;
}): string[] {
  return [
    createShipRunCommand(options),
    'pnpm lint',
    'pnpm typecheck',
    'pnpm test',
    'pnpm build'
  ];
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown file system error';
}

function createReportIoError(action: string, filePath: string, error: unknown): Error {
  return new Error(`Report file I/O error while ${action} "${filePath}": ${toErrorMessage(error)}`);
}

async function readReportFile(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    throw createReportIoError('reading', filePath, error);
  }
}

async function writeReportFile(filePath: string, content: string): Promise<void> {
  try {
    await writeFile(filePath, content, 'utf8');
  } catch (error) {
    throw createReportIoError('writing', filePath, error);
  }
}

async function appendReportFile(filePath: string, content: string): Promise<void> {
  try {
    await appendFile(filePath, content, 'utf8');
  } catch (error) {
    throw createReportIoError('appending', filePath, error);
  }
}

function getOrCreatePhaseStartMap(context: RunContext): Map<string, number> {
  const existing = phaseStartTimes.get(context);
  if (existing !== undefined) {
    return existing;
  }

  const created = new Map<string, number>();
  phaseStartTimes.set(context, created);
  return created;
}

function getOrCreatePhaseTimingRecord(context: RunContext, phase: string): PhaseTimingRecord {
  const existing = context.phaseTimings[phase];
  if (existing !== undefined) {
    return existing;
  }

  const created: PhaseTimingRecord = {
    runs: 0,
    totalDurationMs: 0,
    lastDurationMs: null,
    lastStartedAt: null,
    lastEndedAt: null,
    status: 'RUNNING'
  };
  context.phaseTimings[phase] = created;
  return created;
}

export function recordPhaseStart(
  context: RunContext,
  phase: string,
  now: Date = new Date()
): void {
  const phaseTiming = getOrCreatePhaseTimingRecord(context, phase);
  phaseTiming.lastStartedAt = now.toISOString();
  phaseTiming.lastEndedAt = null;
  phaseTiming.lastDurationMs = null;
  phaseTiming.status = 'RUNNING';
  getOrCreatePhaseStartMap(context).set(phase, now.getTime());
}

export function recordPhaseCompletion(
  context: RunContext,
  phase: string,
  status: CompletedPhaseTimingStatus,
  now: Date = new Date()
): void {
  const phaseTiming = getOrCreatePhaseTimingRecord(context, phase);
  const startTimes = getOrCreatePhaseStartMap(context);
  const startTime = startTimes.get(phase);
  if (startTime !== undefined) {
    startTimes.delete(phase);
  }

  const endedAt = now.toISOString();
  const startedAt = startTime !== undefined
    ? new Date(startTime).toISOString()
    : phaseTiming.lastStartedAt ?? endedAt;
  const durationMs = Math.max(0, now.getTime() - (startTime ?? now.getTime()));

  phaseTiming.runs += 1;
  phaseTiming.totalDurationMs += durationMs;
  phaseTiming.lastDurationMs = durationMs;
  phaseTiming.lastStartedAt = startedAt;
  phaseTiming.lastEndedAt = endedAt;
  phaseTiming.status = status;
}

export function updateRunSummaryDetails(
  context: RunContext,
  details: Partial<RunSummaryDetails>
): void {
  context.reportDetails = {
    ...context.reportDetails,
    ...details,
    runCommands: details.runCommands ?? context.reportDetails.runCommands
  };
}

function createSummaryContent(context: RunContext, status: RunStatus, message: string): string {
  const runCommands =
    context.reportDetails.runCommands.length > 0
      ? context.reportDetails.runCommands
      : ['none'];

  return [
    '# Run Summary',
    '',
    `Project: ${context.reportDetails.projectName}`,
    `Run ID: ${context.runId}`,
    `Status: ${status}`,
    `Phase: ${context.state}`,
    `Template: ${context.template}`,
    `Brief: ${context.briefPath}`,
    `Iteration count: ${context.iteration}`,
    `Max iterations: ${context.maxIterations}`,
    `Git enabled: ${context.gitEnabled}`,
    `Command timeout (ms): ${context.timeoutPolicy.commandTimeoutMs}`,
    `Phase timeout (ms): ${context.timeoutPolicy.phaseTimeoutMs}`,
    '',
    'Run commands:',
    ...runCommands.map((command) => `- ${command}`),
    '',
    'Produced software:',
    `- ${context.reportDetails.producedSoftwareDescription}`,
    '',
    `Message: ${message}`,
    ''
  ].join('\n');
}

function createMetricsContent(context: RunContext, status: RunStatus): string {
  return JSON.stringify(
    {
      finalStatus: status,
      phaseState: context.state,
      iterationCount: context.iteration,
      maxIterations: context.maxIterations,
      gitEnabled: context.gitEnabled,
      timeoutPolicy: context.timeoutPolicy,
      phaseTimings: context.phaseTimings,
      toolUsageCounts: context.toolUsageCounts,
      commandResults: context.commandResults
    },
    null,
    2
  ).concat('\n');
}

export async function initializeRunContext(options: RunContextInitOptions): Promise<RunContext> {
  const timestamp = formatTimestamp(options.now ?? new Date());
  const briefSlug = slugifyBriefPath(options.briefPath);
  const runId = `${timestamp}_${briefSlug}`;
  const root = resolve(process.cwd(), '.miniorg', 'runs', runId);

  const context: RunContext = {
    runId,
    briefPath: options.briefPath,
    template: options.template,
    maxIterations: options.maxIterations,
    iteration: 1,
    state: 'INIT',
    paths: {
      root,
      workspace: join(root, 'workspace'),
      transcript: join(root, 'transcript.md'),
      artifacts: join(root, 'artifacts.json'),
      metrics: join(root, 'metrics.json'),
      summary: join(root, 'summary.md')
    },
    gitEnabled: options.gitEnabled,
    verbose: options.verbose,
    timeoutPolicy: {
      commandTimeoutMs: options.timeoutPolicy.commandTimeoutMs,
      phaseTimeoutMs: options.timeoutPolicy.phaseTimeoutMs
    },
    reportDetails: {
      projectName: deriveProjectNameFromBriefPath(options.briefPath),
      runCommands: createDefaultRunCommands({
        briefPath: options.briefPath,
        template: options.template,
        maxIterations: options.maxIterations,
        verbose: options.verbose,
        gitEnabled: options.gitEnabled
      }),
      producedSoftwareDescription: `Generated software scaffold from the ${options.template} template.`
    },
    phaseTimings: {},
    toolUsageCounts: {},
    commandResults: []
  };

  recordPhaseStart(context, 'INIT');
  try {
    await mkdir(context.paths.workspace, { recursive: true });
    await Promise.all([
      writeReportFile(context.paths.transcript, '# Transcript\n'),
      writeReportFile(context.paths.artifacts, '[]\n'),
      writeReportFile(context.paths.metrics, createMetricsContent(context, 'RUNNING')),
      writeReportFile(context.paths.summary, createSummaryContent(context, 'RUNNING', 'Run initialized'))
    ]);
    recordPhaseCompletion(context, 'INIT', 'PASS');
  } catch (error) {
    recordPhaseCompletion(context, 'INIT', 'FAIL');
    throw error;
  }

  return context;
}

export async function finalizeRunContext(
  context: RunContext,
  status: FinalStatus,
  message: string
): Promise<void> {
  context.state = status === 'PASS' ? 'DONE' : 'FAILED';
  await Promise.all([
    writeReportFile(context.paths.metrics, createMetricsContent(context, status)),
    writeReportFile(context.paths.summary, createSummaryContent(context, status, message))
  ]);
}

export async function appendArtifactRecord(
  context: RunContext,
  record: Omit<ArtifactRecord, 'timestamp'> & { timestamp?: string }
): Promise<void> {
  const existingRaw = await readReportFile(context.paths.artifacts);
  const parsed = JSON.parse(existingRaw) as unknown;

  if (!Array.isArray(parsed)) {
    throw new Error('Artifacts file is not a JSON array.');
  }

  const nextRecord: ArtifactRecord = {
    ...record,
    timestamp: record.timestamp ?? new Date().toISOString()
  };

  parsed.push(nextRecord);
  await writeReportFile(context.paths.artifacts, `${JSON.stringify(parsed, null, 2)}\n`);
}

export async function appendTranscriptSection(
  context: RunContext,
  sectionTitle: string,
  lines: string[]
): Promise<void> {
  const entry = [``, `## ${sectionTitle}`, ...lines.map((line) => `- ${line}`), ``].join('\n');
  await appendReportFile(context.paths.transcript, entry);
}

export function recordToolUsageCounts(
  context: RunContext,
  counts: ToolUsageCounts
): void {
  for (const [toolName, count] of Object.entries(counts)) {
    if (count <= 0) {
      continue;
    }

    context.toolUsageCounts[toolName] = (context.toolUsageCounts[toolName] ?? 0) + count;
  }
}

export function recordCommandResult(
  context: RunContext,
  result: CommandResultRecord
): void {
  context.commandResults.push({ ...result });
}

export function recordOutstandingPhaseFailures(
  context: RunContext,
  now: Date = new Date()
): void {
  const runningPhases = Object.entries(context.phaseTimings)
    .filter(([, timing]) => timing.status === 'RUNNING')
    .map(([phase]) => phase);

  for (const phase of runningPhases) {
    recordPhaseCompletion(context, phase, 'FAIL', now);
  }
}
