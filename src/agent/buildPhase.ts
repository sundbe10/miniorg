import type { Ticket } from '../tickets/types.js';
import type { ProjectContext } from './types.js';
import type { AgentSessionConfig, AgentSessionResult, SessionRunner } from './session.js';
import { runAgentSession } from './session.js';

export type BuildPhaseConfig = {
  ticket: Ticket;
  context: ProjectContext;
  allowedTools?: string[];
  maxTurns?: number;
  timeoutMs?: number;
};

export type BuildPhaseDeps = {
  runSession?: SessionRunner;
};

export const BUILD_ALLOWED_TOOLS = [
  'Bash',
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep'
];
export const BUILD_MAX_TURNS = 80;

export function buildTicketPrompt(
  ticket: Ticket,
  context: ProjectContext
): string {
  const criteria =
    ticket.acceptanceCriteria !== undefined &&
    ticket.acceptanceCriteria.length > 0
      ? ticket.acceptanceCriteria.map((c) => `- ${c}`).join('\n')
      : 'None specified';

  const recentFiles =
    context.recentChanges.length > 0
      ? context.recentChanges.join(', ')
      : 'None';

  const completedTicketsSection =
    context.completedTickets !== undefined &&
    context.completedTickets.length > 0
      ? [
          '',
          '## Previously Completed Tickets',
          ...context.completedTickets.map(
            (t) => `- ${t.id} (${t.title}): ${t.summary}`
          )
        ]
      : [];

  return [
    `You are implementing ticket ${ticket.id}: ${ticket.title}`,
    '',
    '## Description',
    ticket.description,
    '',
    '## Acceptance Criteria',
    criteria,
    '',
    '## Project Context',
    `- Workspace: ${context.workspaceRoot}`,
    `- Recently changed files: ${recentFiles}`,
    ...completedTicketsSection,
    '',
    '## Instructions',
    '1. Read relevant existing code first to understand the codebase',
    '2. Implement the ticket requirements',
    '3. Write or update tests',
    '4. Run `pnpm test` and fix any failures',
    '5. Run `pnpm lint` and `pnpm typecheck` and fix any issues',
    '6. When all checks pass, summarize what you changed'
  ].join('\n');
}

export async function runBuildPhase(
  config: BuildPhaseConfig,
  deps: BuildPhaseDeps = {}
): Promise<AgentSessionResult> {
  const runSession =
    deps.runSession ?? ((c: AgentSessionConfig) => runAgentSession(c));
  const prompt = buildTicketPrompt(config.ticket, config.context);

  return runSession({
    prompt,
    workspaceRoot: config.context.workspaceRoot,
    allowedTools: config.allowedTools ?? BUILD_ALLOWED_TOOLS,
    maxTurns: config.maxTurns ?? BUILD_MAX_TURNS,
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {})
  });
}
