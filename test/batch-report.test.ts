import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createBatchReport,
  writeBatchReport,
  loadBatchReport,
  findLatestReport,
  formatBatchReportMarkdown,
  formatDuration
} from '../src/orchestrator/batchReport.js';
import type { BatchReport } from '../src/orchestrator/batchReport.js';
import { createQueue, markInProgress, markDone, markFailed, skipDependentsOf } from '../src/tickets/queue.js';
import type { TicketInput } from '../src/tickets/types.js';

function makeQueue(inputs: TicketInput[]) {
  return createQueue(inputs, 'test-batch-001');
}

function sampleReport(): BatchReport {
  return {
    batchId: 'test-batch-001',
    startedAt: '2026-03-09T12:00:00.000Z',
    completedAt: '2026-03-09T12:05:00.000Z',
    durationMs: 300000,
    summary: { total: 2, done: 1, failed: 1, skipped: 0, queued: 0 },
    tickets: [
      {
        id: 'T-1',
        title: 'Login',
        status: 'done',
        durationMs: 5000,
        agentTurns: 10,
        summary: 'Implemented login'
      },
      {
        id: 'T-2',
        title: 'Dashboard',
        status: 'failed',
        durationMs: 0,
        agentTurns: 0,
        summary: '',
        error: 'Build failed'
      }
    ]
  };
}

describe('createBatchReport', () => {
  it('creates report from completed queue', () => {
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' },
      { id: 'T-2', title: 'Dashboard', description: 'Add dashboard' }
    ]);
    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', {
      changedFiles: ['src/auth.ts'],
      summary: 'Implemented login',
      agentTurns: 10,
      durationMs: 5000
    });
    markInProgress(queue, 'T-2');
    markDone(queue, 'T-2', {
      changedFiles: [],
      summary: 'Built dashboard',
      agentTurns: 8,
      durationMs: 3000
    });

    const report = createBatchReport(
      queue,
      '2026-03-09T12:00:00.000Z',
      '2026-03-09T12:01:00.000Z',
      60000
    );

    expect(report.batchId).toBe('test-batch-001');
    expect(report.durationMs).toBe(60000);
    expect(report.summary.total).toBe(2);
    expect(report.summary.done).toBe(2);
    expect(report.tickets).toHaveLength(2);
  });

  it('includes per-ticket results', () => {
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', {
      changedFiles: ['src/auth.ts'],
      summary: 'Done',
      agentTurns: 10,
      durationMs: 5000
    });

    const report = createBatchReport(queue, '', '', 0);
    const ticket = report.tickets[0];

    expect(ticket?.id).toBe('T-1');
    expect(ticket?.title).toBe('Login');
    expect(ticket?.status).toBe('done');
    expect(ticket?.durationMs).toBe(5000);
    expect(ticket?.agentTurns).toBe(10);
    expect(ticket?.summary).toBe('Done');
  });

  it('handles failed and skipped tickets', () => {
    const queue = makeQueue([
      { id: 'T-1', title: 'Fails', description: 'Will fail' },
      { id: 'T-2', title: 'Skipped', description: 'Dep', dependsOn: ['T-1'] }
    ]);
    markInProgress(queue, 'T-1');
    markFailed(queue, 'T-1', new Error('Build broke'));
    skipDependentsOf(queue, 'T-1');

    const report = createBatchReport(queue, '', '', 0);

    expect(report.summary.failed).toBe(1);
    expect(report.summary.skipped).toBe(1);

    const failed = report.tickets.find((t) => t.id === 'T-1');
    expect(failed?.status).toBe('failed');
    expect(failed?.error).toBe('Build broke');

    const skipped = report.tickets.find((t) => t.id === 'T-2');
    expect(skipped?.status).toBe('skipped');
  });
});

describe('writeBatchReport / loadBatchReport', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-report-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('writes and reads back a report', async () => {
    const report = sampleReport();
    const path = await writeBatchReport(report, tempDir);

    expect(path).toContain('.miniorg/reports/test-batch-001.json');

    const loaded = await loadBatchReport('test-batch-001', tempDir);
    expect(loaded.batchId).toBe('test-batch-001');
    expect(loaded.summary.total).toBe(2);
    expect(loaded.tickets).toHaveLength(2);
  });

  it('creates reports directory', async () => {
    const report = sampleReport();
    const path = await writeBatchReport(report, tempDir);

    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as BatchReport;
    expect(parsed.batchId).toBe('test-batch-001');
  });

  it('throws for missing report', async () => {
    await expect(loadBatchReport('nonexistent', tempDir)).rejects.toThrow(
      /Failed to read report/
    );
  });
});

describe('findLatestReport', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-report-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('finds most recent report', async () => {
    const report1: BatchReport = {
      ...sampleReport(),
      batchId: 'batch-old',
      completedAt: '2026-03-09T10:00:00.000Z'
    };
    const report2: BatchReport = {
      ...sampleReport(),
      batchId: 'batch-new',
      completedAt: '2026-03-09T12:00:00.000Z'
    };
    await writeBatchReport(report1, tempDir);
    await writeBatchReport(report2, tempDir);

    const latest = await findLatestReport(tempDir);
    expect(latest).toBe('batch-new');
  });

  it('returns undefined when no reports exist', async () => {
    const latest = await findLatestReport(tempDir);
    expect(latest).toBeUndefined();
  });
});

describe('formatBatchReportMarkdown', () => {
  it('formats a complete report', () => {
    const report = sampleReport();
    const md = formatBatchReportMarkdown(report);

    expect(md).toContain('# Batch Report');
    expect(md).toContain('test-batch-001');
    expect(md).toContain('Done');
    expect(md).toContain('Failed');
    expect(md).toContain('T-1');
    expect(md).toContain('T-2');
  });

  it('shows done ticket with turns and duration', () => {
    const report: BatchReport = {
      ...sampleReport(),
      tickets: [
        {
          id: 'T-1',
          title: 'Login',
          status: 'done',
          durationMs: 5000,
          agentTurns: 10,
          summary: 'Implemented login'
        }
      ]
    };
    const md = formatBatchReportMarkdown(report);

    expect(md).toContain('T-1');
    expect(md).toContain('Login');
    expect(md).toContain('10 turns');
    expect(md).toContain('Implemented login');
  });

  it('shows failed ticket with error', () => {
    const report: BatchReport = {
      ...sampleReport(),
      tickets: [
        {
          id: 'T-2',
          title: 'Dashboard',
          status: 'failed',
          durationMs: 0,
          agentTurns: 0,
          summary: '',
          error: 'Build failed'
        }
      ]
    };
    const md = formatBatchReportMarkdown(report);

    expect(md).toContain('T-2');
    expect(md).toContain('failed');
    expect(md).toContain('Build failed');
  });

  it('shows skipped ticket', () => {
    const report: BatchReport = {
      ...sampleReport(),
      tickets: [
        {
          id: 'T-3',
          title: 'Settings',
          status: 'skipped',
          durationMs: 0,
          agentTurns: 0,
          summary: ''
        }
      ]
    };
    const md = formatBatchReportMarkdown(report);

    expect(md).toContain('T-3');
    expect(md).toContain('skipped');
  });
});

describe('formatDuration', () => {
  it('formats milliseconds', () => {
    expect(formatDuration(500)).toBe('500ms');
  });

  it('formats seconds', () => {
    expect(formatDuration(5000)).toBe('5.0s');
  });

  it('formats minutes and seconds', () => {
    expect(formatDuration(155000)).toBe('2m 35s');
  });

  it('formats hours and minutes', () => {
    expect(formatDuration(3900000)).toBe('1h 5m');
  });
});
