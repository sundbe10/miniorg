import { describe, expect, it } from 'vitest';
import {
  validateTicketPrompt,
  runValidatePhase,
  VALIDATE_ALLOWED_TOOLS,
  VALIDATE_MAX_TURNS
} from '../src/agent/validatePhase.js';
import type { Ticket } from '../src/tickets/types.js';
import type { ProjectContext } from '../src/agent/types.js';
import type { AgentSessionConfig, AgentSessionResult } from '../src/agent/session.js';

function createTicket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'T-1',
    title: 'Add login page',
    description: 'Implement email/password login with session tokens',
    status: 'in_progress',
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
    result: 'All checks pass. Implementation looks correct.',
    durationMs: 2000,
    turnCount: 5,
    isError: false
  };

  const runSession = async (config: AgentSessionConfig): Promise<AgentSessionResult> => {
    calls.push(config);
    return defaultResult;
  };

  return { runSession, calls, defaultResult };
}

describe('validateTicketPrompt', () => {
  it('includes ticket ID and title', () => {
    const ticket = createTicket({ id: 'PROJ-7', title: 'User settings' });
    const prompt = validateTicketPrompt(ticket, 'Build completed successfully');

    expect(prompt).toContain('PROJ-7');
    expect(prompt).toContain('User settings');
  });

  it('includes ticket description', () => {
    const ticket = createTicket({
      description: 'Add a settings page with theme toggle'
    });
    const prompt = validateTicketPrompt(ticket, 'Done');

    expect(prompt).toContain('Add a settings page with theme toggle');
  });

  it('includes acceptance criteria', () => {
    const ticket = createTicket({
      acceptanceCriteria: ['Theme persists on reload', 'Dark mode works']
    });
    const prompt = validateTicketPrompt(ticket, 'Done');

    expect(prompt).toContain('- Theme persists on reload');
    expect(prompt).toContain('- Dark mode works');
  });

  it('shows "None specified" when no acceptance criteria', () => {
    const prompt = validateTicketPrompt(createTicket(), 'Done');

    expect(prompt).toContain('None specified');
  });

  it('includes build summary', () => {
    const prompt = validateTicketPrompt(
      createTicket(),
      'Added login form with email validation and session token storage'
    );

    expect(prompt).toContain(
      'Added login form with email validation and session token storage'
    );
  });

  it('includes review instructions', () => {
    const prompt = validateTicketPrompt(createTicket(), 'Done');

    expect(prompt).toContain('verify the implementation');
    expect(prompt).toContain('acceptance criteria');
    expect(prompt).toContain('pnpm test');
    expect(prompt).toContain('pnpm typecheck');
  });
});

describe('runValidatePhase', () => {
  it('calls session with QA prompt', async () => {
    const { runSession, calls } = createMockSession();
    const ticket = createTicket({ id: 'T-3' });

    await runValidatePhase(
      { ticket, buildSummary: 'Build done', context: createContext() },
      { runSession }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.prompt).toContain('T-3');
    expect(calls[0]?.prompt).toContain('Build done');
  });

  it('uses restricted tools (no Edit, Write)', async () => {
    const { runSession, calls } = createMockSession();
    await runValidatePhase(
      {
        ticket: createTicket(),
        buildSummary: 'Done',
        context: createContext()
      },
      { runSession }
    );

    expect(calls[0]?.allowedTools).toEqual(VALIDATE_ALLOWED_TOOLS);
    expect(calls[0]?.allowedTools).not.toContain('Edit');
    expect(calls[0]?.allowedTools).not.toContain('Write');
  });

  it('uses fewer max turns than build', async () => {
    const { runSession, calls } = createMockSession();
    await runValidatePhase(
      {
        ticket: createTicket(),
        buildSummary: 'Done',
        context: createContext()
      },
      { runSession }
    );

    expect(calls[0]?.maxTurns).toBe(VALIDATE_MAX_TURNS);
    expect(VALIDATE_MAX_TURNS).toBeLessThan(80);
  });

  it('passes workspace from context', async () => {
    const { runSession, calls } = createMockSession();
    await runValidatePhase(
      {
        ticket: createTicket(),
        buildSummary: 'Done',
        context: createContext({ workspaceRoot: '/code/project' })
      },
      { runSession }
    );

    expect(calls[0]?.workspaceRoot).toBe('/code/project');
  });

  it('forwards custom timeoutMs', async () => {
    const { runSession, calls } = createMockSession();
    await runValidatePhase(
      {
        ticket: createTicket(),
        buildSummary: 'Done',
        context: createContext(),
        timeoutMs: 60000
      },
      { runSession }
    );

    expect(calls[0]?.timeoutMs).toBe(60000);
  });

  it('does not include timeoutMs when not specified', async () => {
    const { runSession, calls } = createMockSession();
    await runValidatePhase(
      {
        ticket: createTicket(),
        buildSummary: 'Done',
        context: createContext()
      },
      { runSession }
    );

    expect(calls[0]).not.toHaveProperty('timeoutMs');
  });

  it('returns the session result', async () => {
    const { runSession, defaultResult } = createMockSession();
    const result = await runValidatePhase(
      {
        ticket: createTicket(),
        buildSummary: 'Done',
        context: createContext()
      },
      { runSession }
    );

    expect(result).toEqual(defaultResult);
  });
});

describe('VALIDATE constants', () => {
  it('uses read-only tool set', () => {
    expect(VALIDATE_ALLOWED_TOOLS).toEqual(['Bash', 'Read', 'Glob', 'Grep']);
  });

  it('uses 20 max turns by default', () => {
    expect(VALIDATE_MAX_TURNS).toBe(20);
  });
});
