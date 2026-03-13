import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createJsonSource } from '../src/tickets/jsonSource.js';
import { createCliSource } from '../src/tickets/cliSource.js';
import { createJiraSource } from '../src/tickets/jiraSource.js';
import {
  findLatestCheckpoint,
  loadCheckpoint,
  saveCheckpoint
} from '../src/tickets/checkpoint.js';
import { createQueue, markDone, markInProgress } from '../src/tickets/queue.js';
import type { TicketInput, TicketResult } from '../src/tickets/types.js';

const VALID_BATCH = {
  tickets: [
    { id: 'T-1', title: 'Login', description: 'Implement login page' },
    {
      id: 'T-2',
      title: 'Dashboard',
      description: 'Build dashboard',
      dependsOn: ['T-1'],
      acceptanceCriteria: ['Dashboard loads in under 2 seconds']
    }
  ]
};

describe('createJsonSource', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-json-source-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('loads tickets from a valid JSON file', async () => {
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');

    const source = createJsonSource('tickets.json', tempDir);
    const tickets = await source.load();
    expect(tickets).toHaveLength(2);
    expect(tickets[0]?.id).toBe('T-1');
    expect(tickets[1]?.dependsOn).toEqual(['T-1']);
  });

  it('sets name to json:<absolutePath>', () => {
    const source = createJsonSource('tickets.json', tempDir);
    expect(source.name).toContain('json:');
    expect(source.name).toContain(tempDir);
  });

  it('rejects missing file', async () => {
    const source = createJsonSource('nonexistent.json', tempDir);
    await expect(source.load()).rejects.toThrow('Failed to read ticket file');
  });

  it('rejects invalid JSON', async () => {
    const filePath = join(tempDir, 'bad.json');
    await writeFile(filePath, '{not valid json}', 'utf8');

    const source = createJsonSource('bad.json', tempDir);
    await expect(source.load()).rejects.toThrow('is not valid JSON');
  });

  it('rejects schema-invalid content', async () => {
    const filePath = join(tempDir, 'invalid.json');
    await writeFile(
      filePath,
      JSON.stringify({ tickets: [{ id: '', title: 'X', description: 'Y' }] }),
      'utf8'
    );

    const source = createJsonSource('invalid.json', tempDir);
    await expect(source.load()).rejects.toThrow('failed schema validation');
  });

  it('rejects file with extra properties on tickets', async () => {
    const filePath = join(tempDir, 'extra.json');
    await writeFile(
      filePath,
      JSON.stringify({
        tickets: [{ id: 'T-1', title: 'X', description: 'Y', foo: 'bar' }]
      }),
      'utf8'
    );

    const source = createJsonSource('extra.json', tempDir);
    await expect(source.load()).rejects.toThrow('failed schema validation');
  });
});

describe('createCliSource', () => {
  it('creates a single ticket from title', async () => {
    const source = createCliSource('Add login page');
    const tickets = await source.load();
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.id).toBe('CLI-001');
    expect(tickets[0]?.title).toBe('Add login page');
    expect(tickets[0]?.description).toBe('Add login page');
  });

  it('trims whitespace from title', async () => {
    const source = createCliSource('  spaced title  ');
    const tickets = await source.load();
    expect(tickets[0]?.title).toBe('spaced title');
  });

  it('rejects empty title', async () => {
    const source = createCliSource('   ');
    await expect(source.load()).rejects.toThrow('Ticket title must not be empty');
  });

  it('has name "cli"', () => {
    const source = createCliSource('test');
    expect(source.name).toBe('cli');
  });
});

describe('createJiraSource', () => {
  it('throws not-implemented error', async () => {
    const source = createJiraSource('PROJ-100..150');
    await expect(source.load()).rejects.toThrow('not yet implemented');
  });
});

describe('checkpoint', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-checkpoint-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function sampleInputs(): TicketInput[] {
    return [
      { id: 'T-1', title: 'Login', description: 'Implement login' },
      { id: 'T-2', title: 'Dashboard', description: 'Build dashboard', dependsOn: ['T-1'] }
    ];
  }

  function sampleResult(): TicketResult {
    return {
      changedFiles: ['src/login.ts'],
      summary: 'Done',
      agentTurns: 5,
      durationMs: 10000
    };
  }

  it('saves and loads checkpoint preserving queue state', async () => {
    const queue = createQueue(sampleInputs(), 'batch-1');
    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', sampleResult());

    const filePath = await saveCheckpoint(queue, tempDir);
    expect(filePath).toContain('batch-1.json');

    const loaded = await loadCheckpoint('batch-1', tempDir);
    expect(loaded.batchId).toBe('batch-1');
    expect(loaded.tickets).toHaveLength(2);
    expect(loaded.order).toEqual(['T-1', 'T-2']);
    expect(loaded.tickets.find((t) => t.id === 'T-1')?.status).toBe('done');
    expect(loaded.tickets.find((t) => t.id === 'T-2')?.status).toBe('queued');
  });

  it('creates checkpoint directory if missing', async () => {
    const queue = createQueue(sampleInputs(), 'batch-2');
    const filePath = await saveCheckpoint(queue, tempDir);
    expect(filePath).toContain('.miniorg/checkpoints/batch-2.json');
  });

  it('throws for missing checkpoint file', async () => {
    await expect(loadCheckpoint('nonexistent', tempDir)).rejects.toThrow(
      'Failed to read checkpoint'
    );
  });

  it('finds latest checkpoint', async () => {
    const q1 = createQueue(
      [{ id: 'A', title: 'A', description: 'd' }],
      'batch-old'
    );
    await saveCheckpoint(q1, tempDir);

    // Small delay to ensure different timestamps
    await new Promise((resolve) => setTimeout(resolve, 10));

    const q2 = createQueue(
      [{ id: 'B', title: 'B', description: 'd' }],
      'batch-new'
    );
    await saveCheckpoint(q2, tempDir);

    const latest = await findLatestCheckpoint(tempDir);
    expect(latest).toBe('batch-new');
  });

  it('returns undefined when no checkpoints exist', async () => {
    const latest = await findLatestCheckpoint(tempDir);
    expect(latest).toBeUndefined();
  });

  it('overwrites existing checkpoint for same batch', async () => {
    const queue = createQueue(sampleInputs(), 'batch-ow');
    await saveCheckpoint(queue, tempDir);

    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', sampleResult());
    await saveCheckpoint(queue, tempDir);

    const loaded = await loadCheckpoint('batch-ow', tempDir);
    expect(loaded.tickets.find((t) => t.id === 'T-1')?.status).toBe('done');
  });
});
