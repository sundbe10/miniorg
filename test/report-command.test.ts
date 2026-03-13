import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runReportCommand } from '../src/reportCommand.js';
import { writeBatchReport } from '../src/orchestrator/batchReport.js';
import type { BatchReport } from '../src/orchestrator/batchReport.js';

function createWritableBuffer(): { output: Writable; read: () => string } {
  let data = '';
  return {
    output: new Writable({
      write(chunk, _encoding, callback) {
        data += String(chunk);
        callback();
      }
    }),
    read: () => data
  };
}

function sampleReport(overrides: Partial<BatchReport> = {}): BatchReport {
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
    ],
    ...overrides
  };
}

describe('runReportCommand', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-report-cmd-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('displays markdown report', async () => {
    await writeBatchReport(sampleReport(), tempDir);

    const { output, read } = createWritableBuffer();
    await runReportCommand({ batchId: 'test-batch-001', cwd: tempDir, output });

    expect(read()).toContain('# Batch Report');
    expect(read()).toContain('T-1');
    expect(read()).toContain('T-2');
  });

  it('displays JSON when requested', async () => {
    await writeBatchReport(sampleReport(), tempDir);

    const { output, read } = createWritableBuffer();
    await runReportCommand({
      batchId: 'test-batch-001',
      json: true,
      cwd: tempDir,
      output
    });

    const parsed = JSON.parse(read()) as BatchReport;
    expect(parsed.batchId).toBe('test-batch-001');
    expect(parsed.summary.total).toBe(2);
  });

  it('uses latest report when no batch ID specified', async () => {
    await writeBatchReport(sampleReport(), tempDir);

    const { output, read } = createWritableBuffer();
    await runReportCommand({ cwd: tempDir, output });

    expect(read()).toContain('# Batch Report');
    expect(read()).toContain('test-batch-001');
  });

  it('throws when no reports exist', async () => {
    const { output } = createWritableBuffer();
    await expect(runReportCommand({ cwd: tempDir, output })).rejects.toThrow(
      'No reports found'
    );
  });
});
