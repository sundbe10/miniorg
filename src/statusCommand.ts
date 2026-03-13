import { findLatestCheckpoint, loadCheckpoint } from './tickets/checkpoint.js';
import { summarize } from './tickets/queue.js';
import type { BatchSummary } from './tickets/queue.js';

export type StatusCommandOptions = {
  batchId?: string;
  cwd?: string;
  output?: NodeJS.WritableStream;
};

export type StatusCommandResult = {
  batchId: string;
  summary: BatchSummary;
};

function log(output: NodeJS.WritableStream, message: string): void {
  output.write(`${message}\n`);
}

function statusSymbol(status: string): string {
  if (status === 'done') return 'done';
  if (status === 'failed') return 'FAILED';
  if (status === 'skipped') return 'skipped';
  if (status === 'in_progress') return 'running';
  return 'queued';
}

export async function runStatusCommand(
  options: StatusCommandOptions = {}
): Promise<StatusCommandResult> {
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

  const queue = await loadCheckpoint(batchId, cwd);
  const summary = summarize(queue);

  log(output, `[STATUS] Batch: ${batchId}`);

  const completePct =
    summary.total > 0
      ? Math.round(((summary.done + summary.failed + summary.skipped) / summary.total) * 100)
      : 0;

  log(
    output,
    `[STATUS] Progress: ${summary.done + summary.failed + summary.skipped}/${summary.total} (${completePct}%) — ${summary.done} done, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.queued} queued`
  );

  log(output, '');
  for (const ticketInfo of summary.tickets) {
    log(output, `  ${statusSymbol(ticketInfo.status).padEnd(7)} ${ticketInfo.id}: ${ticketInfo.title}`);
  }

  return { batchId, summary };
}
