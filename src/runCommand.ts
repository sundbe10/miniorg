import { stdin as defaultInput } from 'node:process';
import { basename } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createCliSource } from './tickets/cliSource.js';
import { findLatestCheckpoint, loadCheckpoint, saveCheckpoint } from './tickets/checkpoint.js';
import { createJsonSource } from './tickets/jsonSource.js';
import { createJiraSource } from './tickets/jiraSource.js';
import { createPlanSource, discoverPlanFiles, formatPlanFileChoice } from './tickets/planSource.js';
import { createQueue, summarize } from './tickets/queue.js';
import type { BatchSummary, TicketQueue } from './tickets/queue.js';
import type { TicketSource } from './tickets/types.js';

export type RunCommandOptions = {
  ticketFile?: string;
  ticket?: string;
  jira?: string;
  cwd?: string;
  verbose?: boolean;
  output?: NodeJS.WritableStream;
  input?: NodeJS.ReadableStream;
};

export type RunCommandResult = {
  queue: TicketQueue;
  summary: BatchSummary;
  checkpointPath: string;
};

function log(output: NodeJS.WritableStream, message: string): void {
  output.write(`${message}\n`);
}

async function promptPlanSelection(
  planFiles: string[],
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Promise<string> {
  log(output, '[INPUT] Multiple plans found in .miniorg/plans/. Select one:');
  for (const [index, filePath] of planFiles.entries()) {
    log(output, `  ${index + 1}. ${formatPlanFileChoice(filePath)}`);
  }

  const readlineInterface = createInterface({ input, output });
  try {
    while (true) {
      const answer = await readlineInterface.question('Enter number: ');
      const choice = parseInt(answer.trim(), 10);
      if (Number.isFinite(choice) && choice >= 1 && choice <= planFiles.length) {
        const selected = planFiles[choice - 1];
        if (selected !== undefined) {
          return selected;
        }
      }
      log(output, `[WARN] Invalid selection "${answer.trim()}". Enter 1-${planFiles.length}.`);
    }
  } finally {
    readlineInterface.close();
  }
}

async function resolveSourceFromPlans(
  cwd: string,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Promise<TicketSource> {
  const planFiles = await discoverPlanFiles(cwd);

  if (planFiles.length === 0) {
    throw new Error(
      'No ticket source specified and no plans found in .miniorg/plans/. Use a ticket file path, --ticket, --jira, or run `miniorg plan` first.'
    );
  }

  if (planFiles.length === 1) {
    const selectedPath = planFiles[0]!;
    log(output, `[RUN] Auto-selected plan: ${basename(selectedPath)}`);
    return createPlanSource(selectedPath);
  }

  const selectedPath = await promptPlanSelection(planFiles, input, output);
  log(output, `[RUN] Selected plan: ${basename(selectedPath)}`);
  return createPlanSource(selectedPath);
}

export async function runRunCommand(
  options: RunCommandOptions = {}
): Promise<RunCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  const output = options.output ?? process.stdout;
  const input = options.input ?? defaultInput;

  let source: TicketSource;
  if (options.ticketFile !== undefined) {
    source = createJsonSource(options.ticketFile, cwd);
  } else if (options.ticket !== undefined) {
    source = createCliSource(options.ticket);
  } else if (options.jira !== undefined) {
    source = createJiraSource(options.jira);
  } else {
    source = await resolveSourceFromPlans(cwd, input, output);
  }

  log(output, `[RUN] Loading tickets from ${source.name}`);
  const inputs = await source.load();
  log(output, `[RUN] Loaded ${inputs.length} ticket(s)`);

  const queue = createQueue(inputs);
  log(output, `[RUN] Queue created: ${queue.order.length} ticket(s) dependency-ordered`);

  if (options.verbose) {
    for (const id of queue.order) {
      const ticket = queue.tickets.find((t) => t.id === id);
      if (ticket !== undefined) {
        log(output, `[VERBOSE][RUN] ${ticket.id}: ${ticket.title}`);
      }
    }
  }

  const checkpointPath = await saveCheckpoint(queue, cwd);
  log(output, `[RUN] Checkpoint saved: ${checkpointPath}`);

  const summary = summarize(queue);
  log(output, `[SUMMARY] PASS Queue ready: ${summary.total} ticket(s)`);

  return { queue, summary, checkpointPath };
}

export type ResumeCommandOptions = {
  batchId?: string;
  cwd?: string;
  verbose?: boolean;
  output?: NodeJS.WritableStream;
};

export type ResumeCommandResult = {
  queue: TicketQueue;
  summary: BatchSummary;
};

export async function runResumeCommand(
  options: ResumeCommandOptions = {}
): Promise<ResumeCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  const output = options.output ?? process.stdout;

  let batchId: string;
  if (options.batchId !== undefined) {
    batchId = options.batchId;
  } else {
    const latest = await findLatestCheckpoint(cwd);
    if (latest === undefined) {
      throw new Error('No checkpoints found. Run `miniorg run` first.');
    }
    batchId = latest;
  }

  log(output, `[RESUME] Loading checkpoint: ${batchId}`);
  const queue = await loadCheckpoint(batchId, cwd);

  const summary = summarize(queue);
  log(
    output,
    `[RESUME] Batch ${summary.batchId}: ${summary.done} done, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.queued} queued`
  );
  log(output, `[SUMMARY] PASS Resumed batch: ${summary.total} ticket(s)`);

  return { queue, summary };
}
