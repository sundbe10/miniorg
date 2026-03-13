import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TicketQueue } from '../tickets/queue.js';
import { summarize } from '../tickets/queue.js';
import type { TicketStatus } from '../tickets/types.js';

export type BatchReportTicket = {
  id: string;
  title: string;
  status: TicketStatus;
  durationMs: number;
  agentTurns: number;
  summary: string;
  error?: string;
};

export type BatchReport = {
  batchId: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  summary: {
    total: number;
    done: number;
    failed: number;
    skipped: number;
    queued: number;
  };
  tickets: BatchReportTicket[];
};

function reportsDir(basePath?: string): string {
  return resolve(basePath ?? process.cwd(), '.miniorg', 'reports');
}

function reportFilePath(batchId: string, basePath?: string): string {
  return join(reportsDir(basePath), `${batchId}.json`);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.floor(ms / 1000);
  if (ms < 3600000) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h ${minutes}m`;
}

export function createBatchReport(
  queue: TicketQueue,
  startedAt: string,
  completedAt: string,
  durationMs: number
): BatchReport {
  const batchSummary = summarize(queue);

  const tickets: BatchReportTicket[] = queue.order.map((id) => {
    const ticket = queue.tickets.find((t) => t.id === id);
    if (ticket === undefined) {
      return {
        id,
        title: '',
        status: 'queued' as TicketStatus,
        durationMs: 0,
        agentTurns: 0,
        summary: ''
      };
    }

    return {
      id: ticket.id,
      title: ticket.title,
      status: ticket.status,
      durationMs: ticket.result?.durationMs ?? 0,
      agentTurns: ticket.result?.agentTurns ?? 0,
      summary: ticket.result?.summary ?? '',
      ...(ticket.result?.error !== undefined ? { error: ticket.result.error } : {})
    };
  });

  return {
    batchId: queue.batchId,
    startedAt,
    completedAt,
    durationMs,
    summary: {
      total: batchSummary.total,
      done: batchSummary.done,
      failed: batchSummary.failed,
      skipped: batchSummary.skipped,
      queued: batchSummary.queued
    },
    tickets
  };
}

export async function writeBatchReport(
  report: BatchReport,
  basePath?: string
): Promise<string> {
  const dir = reportsDir(basePath);
  await mkdir(dir, { recursive: true });

  const filePath = reportFilePath(report.batchId, basePath);
  await writeFile(filePath, JSON.stringify(report, null, 2).concat('\n'), 'utf8');
  return filePath;
}

export async function loadBatchReport(
  batchId: string,
  basePath?: string
): Promise<BatchReport> {
  const filePath = reportFilePath(batchId, basePath);

  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    throw new Error(`Failed to read report "${filePath}": ${message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Report "${filePath}" is not valid JSON`);
  }

  return parsed as BatchReport;
}

export async function findLatestReport(
  basePath?: string
): Promise<string | undefined> {
  const dir = reportsDir(basePath);

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return undefined;
  }

  const reports = entries
    .filter((e) => e.endsWith('.json'))
    .map((e) => e.replace(/\.json$/, ''));

  if (reports.length === 0) return undefined;

  let latest: { batchId: string; timestamp: string } | undefined;

  for (const batchId of reports) {
    try {
      const raw = await readFile(join(dir, `${batchId}.json`), 'utf8');
      const data = JSON.parse(raw) as Record<string, unknown>;
      const timestamp =
        typeof data['completedAt'] === 'string' ? data['completedAt'] : '';

      if (latest === undefined || timestamp > latest.timestamp) {
        latest = { batchId, timestamp };
      }
    } catch {
      // Skip corrupted reports
    }
  }

  return latest?.batchId;
}

function statusIcon(status: TicketStatus): string {
  if (status === 'done') return '[DONE]';
  if (status === 'failed') return '[FAIL]';
  if (status === 'skipped') return '[SKIP]';
  if (status === 'in_progress') return '[....]';
  return '[    ]';
}

export function formatBatchReportMarkdown(report: BatchReport): string {
  const lines: string[] = [
    '# Batch Report',
    '',
    `**Batch ID:** ${report.batchId}`,
    `**Started:** ${report.startedAt}`,
    `**Completed:** ${report.completedAt}`,
    `**Duration:** ${formatDuration(report.durationMs)}`,
    '',
    '## Summary',
    '',
    `| Status  | Count |`,
    `|---------|-------|`,
    `| Done    | ${report.summary.done} |`,
    `| Failed  | ${report.summary.failed} |`,
    `| Skipped | ${report.summary.skipped} |`,
    `| Queued  | ${report.summary.queued} |`,
    `| **Total** | **${report.summary.total}** |`,
    '',
    '## Tickets',
    ''
  ];

  for (const ticket of report.tickets) {
    const icon = statusIcon(ticket.status);

    if (ticket.status === 'done') {
      lines.push(
        `### ${icon} ${ticket.id} — ${ticket.title} (${ticket.agentTurns} turns, ${formatDuration(ticket.durationMs)})`
      );
      if (ticket.summary.length > 0) {
        lines.push('', ticket.summary);
      }
    } else if (ticket.status === 'failed') {
      lines.push(`### ${icon} ${ticket.id} — ${ticket.title} (failed)`);
      if (ticket.error !== undefined) {
        lines.push('', `Error: ${ticket.error}`);
      }
    } else if (ticket.status === 'skipped') {
      lines.push(`### ${icon} ${ticket.id} — ${ticket.title} (skipped)`);
    } else {
      lines.push(`### ${icon} ${ticket.id} — ${ticket.title} (${ticket.status})`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
