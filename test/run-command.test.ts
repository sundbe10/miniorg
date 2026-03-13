import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runRunCommand, runResumeCommand } from '../src/runCommand.js';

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

describe('runRunCommand', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-run-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('loads tickets from JSON file and creates queue', async () => {
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');

    const { output, read } = createWritableBuffer();
    const result = await runRunCommand({
      ticketFile: 'tickets.json',
      cwd: tempDir,
      output
    });

    expect(result.summary.total).toBe(2);
    expect(result.summary.queued).toBe(2);
    expect(result.checkpointPath).toContain('.miniorg/checkpoints/');
    expect(read()).toContain('[RUN] Loaded 2 ticket(s)');
    expect(read()).toContain('[SUMMARY] PASS Queue ready: 2 ticket(s)');
  });

  it('creates single ticket from --ticket flag', async () => {
    const { output, read } = createWritableBuffer();
    const result = await runRunCommand({
      ticket: 'Add login page',
      cwd: tempDir,
      output
    });

    expect(result.summary.total).toBe(1);
    expect(result.queue.tickets[0]?.title).toBe('Add login page');
    expect(read()).toContain('[RUN] Loading tickets from cli');
  });

  it('prints verbose ticket list', async () => {
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');

    const { output, read } = createWritableBuffer();
    await runRunCommand({
      ticketFile: 'tickets.json',
      cwd: tempDir,
      verbose: true,
      output
    });

    expect(read()).toContain('[VERBOSE][RUN] T-1: Login');
    expect(read()).toContain('[VERBOSE][RUN] T-2: Dashboard');
  });

  it('throws when no source specified and no plans found', async () => {
    const { output } = createWritableBuffer();
    await expect(runRunCommand({ cwd: tempDir, output })).rejects.toThrow(
      'no plans found'
    );
  });

  it('throws for jira source (not implemented)', async () => {
    const { output } = createWritableBuffer();
    await expect(
      runRunCommand({ jira: 'PROJ-100..150', cwd: tempDir, output })
    ).rejects.toThrow('not yet implemented');
  });

  it('auto-selects single plan from .miniorg/plans/', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });
    await writeFile(
      join(plansDir, 'login-20260310_120000.json'),
      JSON.stringify({
        objective: 'Build login',
        scope: ['Auth'],
        epics: [
          {
            id: 'EP-1',
            title: 'Auth',
            dependsOn: [],
            stories: [
              {
                id: 'US-001',
                title: 'Login form',
                dependsOn: [],
                acceptanceCriteria: ['POST /login returns HTTP 200 with a session token']
              }
            ]
          }
        ],
        risks: ['Token expiration'],
        constraints: ['Use existing DB']
      }),
      'utf8'
    );

    const { output, read } = createWritableBuffer();
    const result = await runRunCommand({ cwd: tempDir, output });

    expect(result.summary.total).toBe(1);
    expect(result.queue.tickets[0]?.id).toBe('US-001');
    expect(result.queue.tickets[0]?.title).toBe('Login form');
    expect(read()).toContain('[RUN] Auto-selected plan:');
    expect(read()).toContain('login-20260310_120000.json');
  });

  it('prompts user to select when multiple plans exist', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });

    const makePlan = (id: string, title: string) =>
      JSON.stringify({
        objective: title,
        scope: ['Scope'],
        epics: [
          {
            id: 'EP-1',
            title,
            dependsOn: [],
            stories: [
              {
                id,
                title,
                dependsOn: [],
                acceptanceCriteria: [`${title} produces expected output`]
              }
            ]
          }
        ],
        risks: ['Risk'],
        constraints: ['Constraint']
      });

    await writeFile(join(plansDir, 'alpha-20260308_100000.json'), makePlan('US-A', 'Alpha'), 'utf8');
    await writeFile(join(plansDir, 'beta-20260310_120000.json'), makePlan('US-B', 'Beta'), 'utf8');

    // Simulate user selecting "1" (the most recent plan, beta)
    const input = Readable.from(['1\n']);
    const { output, read } = createWritableBuffer();
    const result = await runRunCommand({ cwd: tempDir, output, input });

    expect(result.summary.total).toBe(1);
    expect(result.queue.tickets[0]?.id).toBe('US-B');
    expect(read()).toContain('[RUN] Selected plan:');
    expect(read()).toContain('beta-20260310_120000.json');
  });
});

describe('runResumeCommand', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-resume-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('resumes from explicit batch ID', async () => {
    // First create a checkpoint
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');

    const { output: runOutput } = createWritableBuffer();
    const runResult = await runRunCommand({
      ticketFile: 'tickets.json',
      cwd: tempDir,
      output: runOutput
    });

    // Now resume
    const { output, read } = createWritableBuffer();
    const result = await runResumeCommand({
      batchId: runResult.queue.batchId,
      cwd: tempDir,
      output
    });

    expect(result.summary.total).toBe(2);
    expect(read()).toContain('[RESUME] Loading checkpoint');
    expect(read()).toContain('[SUMMARY] PASS Resumed batch');
  });

  it('resumes from latest checkpoint when no batch ID specified', async () => {
    const filePath = join(tempDir, 'tickets.json');
    await writeFile(filePath, JSON.stringify(VALID_BATCH), 'utf8');

    const { output: runOutput } = createWritableBuffer();
    await runRunCommand({
      ticketFile: 'tickets.json',
      cwd: tempDir,
      output: runOutput
    });

    const { output, read } = createWritableBuffer();
    const result = await runResumeCommand({ cwd: tempDir, output });

    expect(result.summary.total).toBe(2);
    expect(read()).toContain('[SUMMARY] PASS Resumed batch');
  });

  it('throws when no checkpoints exist', async () => {
    const { output } = createWritableBuffer();
    await expect(runResumeCommand({ cwd: tempDir, output })).rejects.toThrow(
      'No checkpoints found'
    );
  });
});
