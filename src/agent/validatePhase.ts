import type { Ticket } from '../tickets/types.js';
import type { ProjectContext } from './types.js';
import type { AgentSessionConfig, AgentSessionResult, SessionRunner } from './session.js';
import { runAgentSession } from './session.js';

export type ValidatePhaseConfig = {
  ticket: Ticket;
  buildSummary: string;
  context: ProjectContext;
  timeoutMs?: number;
};

export type ValidatePhaseDeps = {
  runSession?: SessionRunner;
};

export const VALIDATE_ALLOWED_TOOLS = ['Bash', 'Read', 'Glob', 'Grep'];
export const VALIDATE_MAX_TURNS = 20;

export function validateTicketPrompt(
  ticket: Ticket,
  buildSummary: string
): string {
  const criteria =
    ticket.acceptanceCriteria !== undefined &&
    ticket.acceptanceCriteria.length > 0
      ? ticket.acceptanceCriteria.map((c) => `- ${c}`).join('\n')
      : 'None specified';

  return [
    `You are reviewing the implementation of ticket ${ticket.id}: ${ticket.title}`,
    '',
    '## Description',
    ticket.description,
    '',
    '## Acceptance Criteria',
    criteria,
    '',
    '## Build Summary',
    buildSummary,
    '',
    '## Instructions',
    '1. Read the changed files and verify the implementation matches the ticket description',
    '2. Check that all acceptance criteria are met',
    '3. Run `pnpm test` to verify tests pass',
    '4. Run `pnpm typecheck` to verify type safety',
    '5. Report any issues found, or confirm the implementation is correct'
  ].join('\n');
}

export async function runValidatePhase(
  config: ValidatePhaseConfig,
  deps: ValidatePhaseDeps = {}
): Promise<AgentSessionResult> {
  const runSession =
    deps.runSession ?? ((c: AgentSessionConfig) => runAgentSession(c));
  const prompt = validateTicketPrompt(config.ticket, config.buildSummary);

  return runSession({
    prompt,
    workspaceRoot: config.context.workspaceRoot,
    allowedTools: VALIDATE_ALLOWED_TOOLS,
    maxTurns: VALIDATE_MAX_TURNS,
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {})
  });
}
