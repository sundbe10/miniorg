import { isAbsolute, relative, resolve } from 'node:path';

export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

const ALLOWED_PNPM_COMMANDS = new Set(['lint', 'typecheck', 'test', 'build']);
const SAFE_COMMAND_TOKEN = /^[-./:=_a-zA-Z0-9]+$/;

export class GuardrailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardrailError';
  }
}

export function ensurePathWithinWorkspace(
  workspaceRoot: string,
  targetPath: string,
  action: string
): string {
  const absoluteWorkspaceRoot = resolve(workspaceRoot);
  const absoluteTargetPath = resolve(absoluteWorkspaceRoot, targetPath);
  const pathDelta = relative(absoluteWorkspaceRoot, absoluteTargetPath);
  const insideWorkspace =
    pathDelta === '' || (!pathDelta.startsWith('..') && !isAbsolute(pathDelta));

  if (!insideWorkspace) {
    throw new GuardrailError(
      `Guardrail blocked ${action}: path escapes workspace root (${absoluteTargetPath})`
    );
  }

  return absoluteTargetPath;
}

export function ensureCommandAllowed(command: string): string {
  const normalized = command.trim().replace(/\s+/g, ' ');

  if (normalized.length === 0) {
    throw new GuardrailError('Guardrail blocked command: command cannot be empty');
  }

  const parts = normalized.split(' ');
  const [binary, subcommand, ...rest] = parts;

  if (binary !== 'pnpm' || subcommand === undefined || !ALLOWED_PNPM_COMMANDS.has(subcommand)) {
    throw new GuardrailError(
      `Guardrail blocked command "${normalized}": only pnpm lint|typecheck|test|build are allowed`
    );
  }

  for (const token of rest) {
    if (!SAFE_COMMAND_TOKEN.test(token)) {
      throw new GuardrailError(
        `Guardrail blocked command "${normalized}": unsupported argument token "${token}"`
      );
    }
  }

  return normalized;
}
