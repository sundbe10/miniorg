# CLAUDE.md

## Project

MiniOrg — a TypeScript CLI for batch-processing software tickets through an agentic workflow. Ingests tickets from JSON/CLI, dependency-orders them into a queue, and manages execution with checkpoint/resume. See `PROPOSAL.md` for the v3 architecture and phased roadmap.

## Commands

```bash
pnpm test          # vitest run — all tests
pnpm typecheck     # tsc --noEmit
pnpm lint          # eslint (known issue: fails on nested runs/ dir, not our fault)
pnpm build         # tsc to dist/
```

Run a single test file: `pnpm test -- test/ticket-queue.test.ts`

## Workflow Rules

- **Test-driven development** — write or update tests *before* writing implementation code. Red-green-refactor: failing test first, then make it pass, then clean up. Every new feature or bug fix must have corresponding test coverage.
- **Keep README.md current** — whenever functionality is added, changed, or removed, update `README.md` to reflect the change. The README is the source of truth for users; it must never describe features that don't exist or omit features that do.

## Code Conventions

- **ESM only** — `"type": "module"` in package.json. All imports use `.js` extensions.
- **Node built-ins** use `node:` prefix: `import { readFile } from 'node:fs/promises'`
- **Strict TypeScript** — `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. Never assign `undefined` to optional properties; use conditional spreading instead:
  ```ts
  // WRONG: { foo: value ?? undefined }
  // RIGHT: ...(value !== undefined ? { foo: value } : {})
  ```
- **Zod schemas** use `z.strictObject()` (disallows extra properties). Import from `'zod'` (not `'zod/v4'`).
- **Named exports only** — no default exports.
- **Type-only imports** — use `import type { ... }` when importing only types.
- **Error patterns** — custom error classes with `readonly` fields, remediation steps. Use `error instanceof Error ? error.message : String(error)` for unknown errors.
- **No `!` assertions** — prefer explicit `undefined` checks over non-null assertions.

## Architecture

```
src/
├── cli.ts                  CLI entry point (commander.js)
├── runCommand.ts           miniorg run / miniorg resume
├── statusCommand.ts        miniorg status (batch progress)
├── reportCommand.ts        miniorg report (batch results)
├── planCommand.ts          miniorg plan (LLM-powered)
├── doctorCommand.ts        miniorg doctor (config + Claude CLI health)
├── configCommand.ts        miniorg config get/set/list/unset
├── initCommand.ts          miniorg init (config bootstrap)
├── tickets/                Ticket system (Phase 2)
│   ├── types.ts            Ticket, TicketInput, TicketSource, Zod schemas
│   ├── queue.ts            Dependency ordering (toposort), status tracking
│   ├── checkpoint.ts       Save/resume queue to .miniorg/checkpoints/
│   ├── jsonSource.ts       Load tickets from JSON file
│   ├── planSource.ts       Load tickets from plan files (auto-discovery)
│   ├── cliSource.ts        Single ticket from --ticket flag
│   └── jiraSource.ts       Jira source (stub)
├── agent/                  Claude CLI agent integration (Phase 3)
│   ├── types.ts            ProjectContext, CompletedTicketSummary shared types
│   ├── session.ts          Claude CLI wrapper (spawn, JSON output parsing)
│   ├── buildPhase.ts       BUILD phase: prompt generation + session execution
│   └── validatePhase.ts    VALIDATE phase: QA review + session execution
├── config/                 XDG-aware global config with Zod validation
├── llm/                    Claude CLI LLM client + structured validation
├── orchestrator/           Run context, phase timing, batch execution
│   ├── runContext.ts       Phase timing, artifact recording, metrics
│   ├── batchRunner.ts      Batch orchestration loop with checkpoint/resume
│   └── batchReport.ts      Batch report generation, persistence, formatting
└── tools/                  Filesystem safety, process runner, guardrails
```

## Testing Patterns

- **Framework**: vitest with `describe`/`it`/`expect`/`vi`
- **Temp dirs**: `mkdtemp` in `beforeEach`, `rm` in `afterEach`
- **Mocking**: `vi.mock()` for modules, `vi.fn()` for functions, `vi.hoisted()` for setup
- **CLI integration tests**: spawn `pnpm exec tsx src/cli.ts` as child process, assert stdout/stderr/exitCode
- **Dependency injection**: commands accept `options` + `dependencies` objects for testability
- **Test location**: `test/*.test.ts` — one file per major module

## Key Design Decisions

- Queue uses Kahn's algorithm for topological sort with priority tiebreaking
- Checkpoint files are plain JSON at `.miniorg/checkpoints/<batchId>.json`
- Batch reports are plain JSON at `.miniorg/reports/<batchId>.json`
- All LLM operations (plan, run, resume) use Claude CLI (`claude -p`) via OAuth — no API keys required
- Help text snapshots are tracked in `docs/help/miniorg-*.txt` and verified by `test/cli-help-snapshots.test.ts`
- The `globalConfig.ts` schema uses `.passthrough()` to preserve unknown fields for forward compatibility
