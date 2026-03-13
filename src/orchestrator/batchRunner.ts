import type { AgentSessionResult } from '../agent/session.js';
import type { BuildPhaseConfig } from '../agent/buildPhase.js';
import type { ValidatePhaseConfig } from '../agent/validatePhase.js';
import type { CompletedTicketSummary } from '../agent/types.js';
import type { ProjectContext } from '../agent/types.js';
import type { BatchSummary, TicketQueue } from '../tickets/queue.js';
import type { TicketResult } from '../tickets/types.js';
import { runBuildPhase } from '../agent/buildPhase.js';
import { runValidatePhase } from '../agent/validatePhase.js';
import {
  isComplete,
  markDone,
  markFailed,
  markInProgress,
  nextTicket,
  skipDependentsOf,
  summarize
} from '../tickets/queue.js';
import { saveCheckpoint } from '../tickets/checkpoint.js';
import { createBatchReport, writeBatchReport } from './batchReport.js';
import type { BatchReport } from './batchReport.js';

export type FailureStrategy = 'skip-dependents' | 'abort' | 'continue';

export type BatchRunOptions = {
  queue: TicketQueue;
  workspaceRoot: string;
  validate?: boolean;
  failureStrategy?: FailureStrategy;
  maxTurnsPerTicket?: number;
  timeoutMsPerTicket?: number;
  checkpointBasePath?: string;
  output?: NodeJS.WritableStream;
};

export type BatchResult = {
  summary: BatchSummary;
  reportPath?: string;
};

export type BatchRunDeps = {
  runBuild?: (config: BuildPhaseConfig) => Promise<AgentSessionResult>;
  runValidate?: (config: ValidatePhaseConfig) => Promise<AgentSessionResult>;
  checkpoint?: (queue: TicketQueue, basePath?: string) => Promise<string>;
  writeReport?: (report: BatchReport, basePath?: string) => Promise<string>;
};

const MAX_CONTEXT_TICKETS = 10;
const MAX_SUMMARY_LENGTH = 200;

function log(output: NodeJS.WritableStream, message: string): void {
  output.write(`${message}\n`);
}

function truncateSummary(summary: string): string {
  const firstLine = summary.split('\n')[0] ?? summary;
  if (firstLine.length <= MAX_SUMMARY_LENGTH) return firstLine;
  return firstLine.slice(0, MAX_SUMMARY_LENGTH) + '...';
}

function recentCompletedTickets(
  tickets: CompletedTicketSummary[]
): CompletedTicketSummary[] {
  if (tickets.length <= MAX_CONTEXT_TICKETS) return [...tickets];
  return tickets.slice(tickets.length - MAX_CONTEXT_TICKETS);
}

export async function runBatch(
  options: BatchRunOptions,
  deps: BatchRunDeps = {}
): Promise<BatchResult> {
  const {
    queue,
    workspaceRoot,
    validate = false,
    failureStrategy = 'skip-dependents',
    checkpointBasePath
  } = options;
  const output = options.output ?? process.stdout;

  const runBuild =
    deps.runBuild ?? ((config: BuildPhaseConfig) => runBuildPhase(config));
  const runValidate =
    deps.runValidate ??
    ((config: ValidatePhaseConfig) => runValidatePhase(config));
  const checkpoint = deps.checkpoint ?? saveCheckpoint;
  const writeReport = deps.writeReport ?? writeBatchReport;

  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const completedTickets: CompletedTicketSummary[] = [];

  // Pre-populate context from already-done tickets (for resume)
  for (const ticket of queue.tickets) {
    if (ticket.status === 'done' && ticket.result !== undefined) {
      completedTickets.push({
        id: ticket.id,
        title: ticket.title,
        summary: truncateSummary(ticket.result.summary)
      });
    }
  }

  while (!isComplete(queue)) {
    const ticket = nextTicket(queue);
    if (ticket === undefined) break;

    log(output, `[TICKET] ${ticket.id} — ${ticket.title}`);
    markInProgress(queue, ticket.id);

    try {
      const context: ProjectContext = {
        workspaceRoot,
        recentChanges: [],
        completedTickets: recentCompletedTickets(completedTickets)
      };

      // BUILD phase
      const buildResult = await runBuild({
        ticket,
        context,
        ...(options.maxTurnsPerTicket !== undefined
          ? { maxTurns: options.maxTurnsPerTicket }
          : {}),
        ...(options.timeoutMsPerTicket !== undefined
          ? { timeoutMs: options.timeoutMsPerTicket }
          : {})
      });

      if (buildResult.isError) {
        throw new Error(buildResult.result);
      }

      // VALIDATE phase (optional)
      if (validate) {
        await runValidate({
          ticket,
          buildSummary: buildResult.result,
          context,
          ...(options.timeoutMsPerTicket !== undefined
            ? { timeoutMs: options.timeoutMsPerTicket }
            : {})
        });
      }

      // Record success
      const result: TicketResult = {
        changedFiles: [],
        summary: buildResult.result,
        agentTurns: buildResult.turnCount,
        durationMs: buildResult.durationMs
      };
      markDone(queue, ticket.id, result);
      log(
        output,
        `[DONE] ${ticket.id} (${buildResult.turnCount} turns, ${buildResult.durationMs}ms)`
      );

      // Update cross-ticket context
      completedTickets.push({
        id: ticket.id,
        title: ticket.title,
        summary: truncateSummary(buildResult.result)
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      markFailed(queue, ticket.id, error);
      log(output, `[FAILED] ${ticket.id}: ${errorMessage}`);

      if (failureStrategy === 'skip-dependents') {
        const skipped = skipDependentsOf(queue, ticket.id);
        if (skipped.length > 0) {
          log(
            output,
            `[SKIPPED] ${skipped.join(', ')} (depend on failed ${ticket.id})`
          );
        }
      } else if (failureStrategy === 'abort') {
        log(output, `[ABORT] Batch aborted due to failure of ${ticket.id}`);
        await checkpoint(queue, checkpointBasePath);
        break;
      }
      // 'continue': just keep processing
    }

    // Checkpoint after every ticket (not reached on abort due to break)
    await checkpoint(queue, checkpointBasePath);
  }

  const completedAt = new Date().toISOString();
  const durationMs = Date.now() - startMs;
  const summary = summarize(queue);
  log(
    output,
    `[BATCH] Complete: ${summary.done} done, ${summary.failed} failed, ${summary.skipped} skipped`
  );

  // Write batch report
  const report = createBatchReport(queue, startedAt, completedAt, durationMs);
  let reportPath: string | undefined;
  try {
    reportPath = await writeReport(report, checkpointBasePath);
    log(output, `[REPORT] ${reportPath}`);
  } catch {
    // Report writing is best-effort
  }

  return {
    summary,
    ...(reportPath !== undefined ? { reportPath } : {})
  };
}
