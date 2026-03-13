import { describe, expect, it, vi } from 'vitest';
import {
  buildTicketPrompt,
  runBuildPhase,
  BUILD_ALLOWED_TOOLS,
  BUILD_MAX_TURNS
} from '../src/agent/buildPhase.js';
import type { BuildPhaseConfig } from '../src/agent/buildPhase.js';
import type { Ticket } from '../src/tickets/types.js';
import type { ProjectContext } from '../src/agent/types.js';
import type { AgentSessionConfig, AgentSessionResult } from '../src/agent/session.js';

function createTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'T-1',
    title: 'Add login page',
    description: 'Implement email/password login with session tokens',
    status: 'queued',
    ...overrides
  };
}

function createContext(overrides: Partial<ProjectContext> = {}): ProjectContext {
  return {
    workspaceRoot: '/tmp/test-project',
    recentChanges: [],
    ...overrides
  };
}

function createMockSession() {
  const calls: AgentSessionConfig[] = [];
  const defaultResult: AgentSessionResult = {
    result: 'Implementation complete',
    durationMs: 5000,
    turnCount: 10,
    isError: false
  };

  const runSession = async (config: AgentSessionConfig): Promise<AgentSessionResult> => {
    calls.push(config);
    return defaultResult;
  };

  return { runSession, calls, defaultResult };
}

describe('buildTicketPrompt', () => {
  it('includes ticket ID and title', () => {
    const ticket = createTicket({ id: 'PROJ-42', title: 'Build dashboard' });
    const prompt = buildTicketPrompt(ticket, createContext());

    expect(prompt).toContain('PROJ-42');
    expect(prompt).toContain('Build dashboard');
  });

  it('includes ticket description', () => {
    const ticket = createTicket({
      description: 'Create a real-time dashboard with charts'
    });
    const prompt = buildTicketPrompt(ticket, createContext());

    expect(prompt).toContain('Create a real-time dashboard with charts');
  });

  it('includes acceptance criteria', () => {
    const ticket = createTicket({
      acceptanceCriteria: [
        'Dashboard loads within 2 seconds',
        'Charts update in real-time'
      ]
    });
    const prompt = buildTicketPrompt(ticket, createContext());

    expect(prompt).toContain('- Dashboard loads within 2 seconds');
    expect(prompt).toContain('- Charts update in real-time');
  });

  it('shows "None specified" when no acceptance criteria', () => {
    const ticket = createTicket();
    const prompt = buildTicketPrompt(ticket, createContext());

    expect(prompt).toContain('None specified');
  });

  it('shows "None specified" for empty acceptance criteria array', () => {
    const ticket = createTicket({ acceptanceCriteria: [] });
    const prompt = buildTicketPrompt(ticket, createContext());

    expect(prompt).toContain('None specified');
  });

  it('includes workspace root', () => {
    const context = createContext({ workspaceRoot: '/my/project' });
    const prompt = buildTicketPrompt(createTicket(), context);

    expect(prompt).toContain('/my/project');
  });

  it('includes recent changes', () => {
    const context = createContext({
      recentChanges: ['src/auth.ts', 'src/routes.ts']
    });
    const prompt = buildTicketPrompt(createTicket(), context);

    expect(prompt).toContain('src/auth.ts');
    expect(prompt).toContain('src/routes.ts');
  });

  it('shows "None" for empty recent changes', () => {
    const context = createContext({ recentChanges: [] });
    const prompt = buildTicketPrompt(createTicket(), context);

    expect(prompt).toContain('Recently changed files: None');
  });

  it('includes build instructions', () => {
    const prompt = buildTicketPrompt(createTicket(), createContext());

    expect(prompt).toContain('Read relevant existing code');
    expect(prompt).toContain('Implement the ticket requirements');
    expect(prompt).toContain('Write or update tests');
    expect(prompt).toContain('pnpm test');
    expect(prompt).toContain('pnpm lint');
    expect(prompt).toContain('pnpm typecheck');
    expect(prompt).toContain('summarize what you changed');
  });

  it('includes completed tickets section when present', () => {
    const context = createContext({
      completedTickets: [
        { id: 'T-0', title: 'Setup', summary: 'Project scaffolding done' },
        { id: 'T-1', title: 'Auth', summary: 'Added JWT auth' }
      ]
    });
    const prompt = buildTicketPrompt(createTicket({ id: 'T-2' }), context);

    expect(prompt).toContain('## Previously Completed Tickets');
    expect(prompt).toContain('T-0 (Setup): Project scaffolding done');
    expect(prompt).toContain('T-1 (Auth): Added JWT auth');
  });

  it('omits completed tickets section when not present', () => {
    const prompt = buildTicketPrompt(createTicket(), createContext());

    expect(prompt).not.toContain('Previously Completed Tickets');
  });

  it('omits completed tickets section when empty array', () => {
    const context = createContext({ completedTickets: [] });
    const prompt = buildTicketPrompt(createTicket(), context);

    expect(prompt).not.toContain('Previously Completed Tickets');
  });
});

describe('runBuildPhase', () => {
  it('calls session with generated prompt', async () => {
    const { runSession, calls } = createMockSession();
    const ticket = createTicket({ id: 'T-5', title: 'Feature X' });
    const context = createContext();

    await runBuildPhase({ ticket, context }, { runSession });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.prompt).toContain('T-5');
    expect(calls[0]?.prompt).toContain('Feature X');
  });

  it('uses default BUILD tools', async () => {
    const { runSession, calls } = createMockSession();
    await runBuildPhase(
      { ticket: createTicket(), context: createContext() },
      { runSession }
    );

    expect(calls[0]?.allowedTools).toEqual(BUILD_ALLOWED_TOOLS);
  });

  it('uses default BUILD max turns', async () => {
    const { runSession, calls } = createMockSession();
    await runBuildPhase(
      { ticket: createTicket(), context: createContext() },
      { runSession }
    );

    expect(calls[0]?.maxTurns).toBe(BUILD_MAX_TURNS);
  });

  it('passes workspace from context', async () => {
    const { runSession, calls } = createMockSession();
    const context = createContext({ workspaceRoot: '/my/ws' });
    await runBuildPhase(
      { ticket: createTicket(), context },
      { runSession }
    );

    expect(calls[0]?.workspaceRoot).toBe('/my/ws');
  });

  it('forwards custom allowedTools', async () => {
    const { runSession, calls } = createMockSession();
    await runBuildPhase(
      {
        ticket: createTicket(),
        context: createContext(),
        allowedTools: ['Read', 'Grep']
      },
      { runSession }
    );

    expect(calls[0]?.allowedTools).toEqual(['Read', 'Grep']);
  });

  it('forwards custom maxTurns', async () => {
    const { runSession, calls } = createMockSession();
    await runBuildPhase(
      { ticket: createTicket(), context: createContext(), maxTurns: 50 },
      { runSession }
    );

    expect(calls[0]?.maxTurns).toBe(50);
  });

  it('forwards custom timeoutMs', async () => {
    const { runSession, calls } = createMockSession();
    await runBuildPhase(
      { ticket: createTicket(), context: createContext(), timeoutMs: 120000 },
      { runSession }
    );

    expect(calls[0]?.timeoutMs).toBe(120000);
  });

  it('does not include timeoutMs when not specified', async () => {
    const { runSession, calls } = createMockSession();
    await runBuildPhase(
      { ticket: createTicket(), context: createContext() },
      { runSession }
    );

    expect(calls[0]).not.toHaveProperty('timeoutMs');
  });

  it('returns the session result', async () => {
    const { runSession, defaultResult } = createMockSession();
    const result = await runBuildPhase(
      { ticket: createTicket(), context: createContext() },
      { runSession }
    );

    expect(result).toEqual(defaultResult);
  });
});

describe('BUILD constants', () => {
  it('uses full tool set by default', () => {
    expect(BUILD_ALLOWED_TOOLS).toEqual([
      'Bash',
      'Read',
      'Edit',
      'Write',
      'Glob',
      'Grep'
    ]);
  });

  it('uses 80 max turns by default', () => {
    expect(BUILD_MAX_TURNS).toBe(80);
  });
});
