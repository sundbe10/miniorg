import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runStatusCommand } from '../src/statusCommand.js';
import { runRunCommand } from '../src/runCommand.js';

const VALID_BATCH = {
  tickets: [
    { id: 'T-1', title: 'Login', description: 'Implement login page' },
    {
      id: 'T-2',
      title: 'Dashboard',
      description: 'Build dashboard',
      dependsOn: ['T-1']
    }
  ]
};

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

describe('runStatusCommand', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-status-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('displays progress from latest checkpoint', async () => {
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');
    const { output: runOutput } = createWritableBuffer();
    await runRunCommand({ ticketFile: 'tickets.json', cwd: tempDir, output: runOutput });

    const { output, read } = createWritableBuffer();
    const result = await runStatusCommand({ cwd: tempDir, output });

    expect(result.summary.total).toBe(2);
    expect(result.summary.queued).toBe(2);
    expect(read()).toContain('[STATUS]');
    expect(read()).toContain('T-1');
    expect(read()).toContain('T-2');
  });

  it('shows specific batch by ID', async () => {
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');
    const { output: runOutput } = createWritableBuffer();
    const runResult = await runRunCommand({
      ticketFile: 'tickets.json',
      cwd: tempDir,
      output: runOutput
    });

    const { output, read } = createWritableBuffer();
    const result = await runStatusCommand({
      batchId: runResult.queue.batchId,
      cwd: tempDir,
      output
    });

    expect(result.batchId).toBe(runResult.queue.batchId);
    expect(result.summary.total).toBe(2);
    expect(read()).toContain(runResult.queue.batchId);
  });

  it('throws when no checkpoints exist', async () => {
    const { output } = createWritableBuffer();
    await expect(runStatusCommand({ cwd: tempDir, output })).rejects.toThrow(
      'No checkpoints found'
    );
  });
});
