import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPlanSource, discoverPlanFiles } from '../src/tickets/planSource.js';

const VALID_PLAN = {
  objective: 'Build a login system',
  scope: ['Authentication', 'Session management'],
  epics: [
    {
      id: 'EP-1',
      title: 'Authentication',
      dependsOn: [],
      stories: [
        {
          id: 'US-001',
          title: 'User login form',
          dependsOn: [],
          acceptanceCriteria: [
            'POST /login returns HTTP 200 with a session token in the response body',
            'Invalid credentials return HTTP 401 with an error message field'
          ]
        },
        {
          id: 'US-002',
          title: 'Session validation middleware',
          dependsOn: ['US-001'],
          acceptanceCriteria: [
            'Requests with a valid session token pass through the middleware and reach the handler',
            'Requests without a token return HTTP 403 with an error response containing code "NO_SESSION"'
          ]
        }
      ]
    }
  ],
  risks: ['Token expiration edge cases'],
  constraints: ['Must use existing database']
};

describe('discoverPlanFiles', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-plan-disc-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('finds .json files in .miniorg/plans/', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });
    await writeFile(join(plansDir, 'login-20260310_120000.json'), JSON.stringify(VALID_PLAN));

    const files = await discoverPlanFiles(tempDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('login-20260310_120000.json');
  });

  it('returns empty array when no plans directory exists', async () => {
    const files = await discoverPlanFiles(tempDir);
    expect(files).toEqual([]);
  });

  it('returns empty array when plans directory is empty', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });

    const files = await discoverPlanFiles(tempDir);
    expect(files).toEqual([]);
  });

  it('returns files sorted by name descending (most recent first)', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });
    await writeFile(join(plansDir, 'login-20260308_100000.json'), JSON.stringify(VALID_PLAN));
    await writeFile(join(plansDir, 'login-20260310_120000.json'), JSON.stringify(VALID_PLAN));
    await writeFile(join(plansDir, 'login-20260309_110000.json'), JSON.stringify(VALID_PLAN));

    const files = await discoverPlanFiles(tempDir);
    expect(files).toHaveLength(3);
    expect(files[0]).toContain('login-20260310_120000.json');
    expect(files[1]).toContain('login-20260309_110000.json');
    expect(files[2]).toContain('login-20260308_100000.json');
  });

  it('ignores non-json files in plans directory', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });
    await writeFile(join(plansDir, 'login-20260310_120000.json'), JSON.stringify(VALID_PLAN));
    await writeFile(join(plansDir, 'notes.txt'), 'some notes');
    await writeFile(join(plansDir, '.gitkeep'), '');

    const files = await discoverPlanFiles(tempDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toContain('.json');
  });
});

describe('createPlanSource', () => {
  let tempDir = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'miniorg-plan-src-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('converts epic stories to ticket inputs with story-level deps', async () => {
    const planPath = join(tempDir, 'plan.json');
    await writeFile(planPath, JSON.stringify(VALID_PLAN));

    const source = createPlanSource(planPath);
    const tickets = await source.load();

    expect(tickets).toHaveLength(2);

    expect(tickets[0]).toEqual({
      id: 'US-001',
      title: 'User login form',
      description:
        'POST /login returns HTTP 200 with a session token in the response body\n' +
        'Invalid credentials return HTTP 401 with an error message field',
      acceptanceCriteria: [
        'POST /login returns HTTP 200 with a session token in the response body',
        'Invalid credentials return HTTP 401 with an error message field'
      ],
      dependsOn: []
    });

    expect(tickets[1]).toEqual({
      id: 'US-002',
      title: 'Session validation middleware',
      description:
        'Requests with a valid session token pass through the middleware and reach the handler\n' +
        'Requests without a token return HTTP 403 with an error response containing code "NO_SESSION"',
      acceptanceCriteria: [
        'Requests with a valid session token pass through the middleware and reach the handler',
        'Requests without a token return HTTP 403 with an error response containing code "NO_SESSION"'
      ],
      dependsOn: ['US-001']
    });
  });

  it('expands epic-level dependencies to story-level dependencies', async () => {
    const plan = {
      objective: 'Build an app',
      scope: ['Auth', 'Dashboard'],
      epics: [
        {
          id: 'EP-1',
          title: 'Auth',
          dependsOn: [],
          stories: [
            { id: 'US-1', title: 'Login', dependsOn: [], acceptanceCriteria: ['POST /login returns HTTP 200'] },
            { id: 'US-2', title: 'Signup', dependsOn: [], acceptanceCriteria: ['POST /signup returns HTTP 201'] }
          ]
        },
        {
          id: 'EP-2',
          title: 'Dashboard',
          dependsOn: ['EP-1'],
          stories: [
            { id: 'US-3', title: 'Dashboard layout', dependsOn: [], acceptanceCriteria: ['GET /dashboard returns HTTP 200'] },
            { id: 'US-4', title: 'Auth guard', dependsOn: ['US-3'], acceptanceCriteria: ['Unauthenticated requests return HTTP 403'] }
          ]
        }
      ],
      risks: ['Scope creep'],
      constraints: ['Use existing DB']
    };
    const planPath = join(tempDir, 'plan.json');
    await writeFile(planPath, JSON.stringify(plan));

    const source = createPlanSource(planPath);
    const tickets = await source.load();

    expect(tickets).toHaveLength(4);

    // EP-1 stories have no epic-level deps
    expect(tickets[0]?.dependsOn).toEqual([]);
    expect(tickets[1]?.dependsOn).toEqual([]);

    // EP-2 stories inherit deps on all EP-1 story IDs
    expect(tickets[2]?.dependsOn).toEqual(expect.arrayContaining(['US-1', 'US-2']));
    // US-4 depends on US-3 (story-level) + US-1, US-2 (epic-level)
    expect(tickets[3]?.dependsOn).toEqual(expect.arrayContaining(['US-1', 'US-2', 'US-3']));
  });

  it('has a descriptive source name', async () => {
    const planPath = join(tempDir, 'plan.json');
    await writeFile(planPath, JSON.stringify(VALID_PLAN));

    const source = createPlanSource(planPath);
    expect(source.name).toContain('plan:');
    expect(source.name).toContain('plan.json');
  });

  it('resolves relative paths against cwd', async () => {
    const plansDir = join(tempDir, '.miniorg', 'plans');
    await mkdir(plansDir, { recursive: true });
    await writeFile(join(plansDir, 'login.json'), JSON.stringify(VALID_PLAN));

    const source = createPlanSource('.miniorg/plans/login.json', tempDir);
    const tickets = await source.load();

    expect(tickets).toHaveLength(2);
  });

  it('throws for invalid plan JSON', async () => {
    const planPath = join(tempDir, 'bad.json');
    await writeFile(planPath, '{ not valid json }');

    const source = createPlanSource(planPath);
    await expect(source.load()).rejects.toThrow('not valid JSON');
  });

  it('throws for valid JSON that does not match plan schema', async () => {
    const planPath = join(tempDir, 'wrong-schema.json');
    await writeFile(planPath, JSON.stringify({ foo: 'bar' }));

    const source = createPlanSource(planPath);
    await expect(source.load()).rejects.toThrow('failed schema validation');
  });

  it('throws for non-existent file', async () => {
    const planPath = join(tempDir, 'missing.json');
    const source = createPlanSource(planPath);
    await expect(source.load()).rejects.toThrow('Failed to read plan file');
  });
});
