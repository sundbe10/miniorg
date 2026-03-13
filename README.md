```
           _       _  ___
 _ __ ___ (_)_ __ (_)/ _ \ _ __ __ _
| '_ ` _ \| | '_ \| | | | | '__/ _` |
| | | | | | | | | | | |_| | | | (_| |
|_| |_| |_|_|_| |_|_|\___/|_|  \__, |
                                |___/
```

# MiniOrg

MiniOrg is a TypeScript CLI for batch-processing software tickets through an agentic workflow. It ingests tickets from JSON files or CLI args, dependency-orders them, and manages queue state with checkpoint/resume support.

> **Status:** MiniOrg v3 is feature-complete. All five phases are done: ticket system, agent integration, batch orchestration, and reporting. See `PROPOSAL.md` for the architecture overview.

## Requirements

- Node.js `>=20`
- `pnpm` `10.x`
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI installed and authenticated

## Quick Start

```bash
pnpm install
pnpm build
```

### Execute a batch of tickets

```bash
# Run from a plan (auto-discovers .miniorg/plans/*.json)
miniorg plan "Build a login system"
miniorg run                                # auto-selects the plan if only one exists
miniorg run                                # prompts to choose if multiple plans exist

# Or provide a ticket file explicitly
miniorg run tickets.json
miniorg run tickets.json --validate       # also run QA validation after each build
miniorg run tickets.json --verbose        # print ordered ticket list before execution
miniorg run tickets.json --dry-run        # create queue and checkpoint without executing
```

### Execution options

```bash
miniorg run tickets.json --fail-strategy skip-dependents  # default: skip dependents of failed tickets
miniorg run tickets.json --fail-strategy abort            # stop batch on first failure
miniorg run tickets.json --fail-strategy continue         # keep going regardless of failures
miniorg run tickets.json --max-turns 50                   # limit agent turns per ticket
miniorg run tickets.json --timeout 120000                 # timeout per ticket in milliseconds
```

### Create a single ad-hoc ticket

```bash
miniorg run --ticket "Add login page"
```

### Resume from a checkpoint

```bash
miniorg resume              # resumes the most recent batch
miniorg resume <batchId>    # resumes a specific batch
miniorg resume --validate   # resume with validation enabled
```

### Check batch progress

```bash
miniorg status              # show progress of the most recent batch
miniorg status <batchId>    # show progress of a specific batch
```

### View batch report

```bash
miniorg report              # display markdown report for the most recent batch
miniorg report <batchId>    # display report for a specific batch
miniorg report --json       # output raw JSON instead of markdown
```

### Planning (LLM-powered)

```bash
miniorg doctor              # verify Claude CLI is available
miniorg plan "Build a local todo CLI with add/list/complete commands"
```

### How Plans Are Structured

The `plan` command doesn't produce a flat list of tasks. It generates a **hierarchical plan** with two levels of grouping and a dependency graph across both:

```
Plan
├── Epic A (e.g. "Authentication")
│   ├── Story US-001: Set up user model
│   ├── Story US-002: Implement login endpoint  (dependsOn: US-001)
│   └── Story US-003: Add auth middleware        (dependsOn: US-002)
├── Epic B (e.g. "Dashboard")  ── dependsOn: Epic A
│   ├── Story US-004: Create dashboard layout
│   └── Story US-005: Add protected routes       (dependsOn: US-004)
└── Epic C (e.g. "Testing & Docs")  ── dependsOn: Epic A, Epic B
    └── Story US-006: Add integration tests
```

**Epics** group related stories by functional area or implementation phase. Each epic can declare dependencies on other epics — stories in a dependent epic implicitly wait for all stories in the upstream epic to complete.

**Stories** are the atomic unit of work. Each story maps to a single agent session during `miniorg run`. Stories can also declare fine-grained `dependsOn` relationships within their own epic for ordering (e.g. "implement endpoint" depends on "set up model").

When `miniorg run` processes a plan, the stories are flattened into a queue and **topologically sorted** (Kahn's algorithm) using both epic-level and story-level dependencies. Stories at the same depth with no ordering constraints between them are tiebroken by priority. This means the agent works through the plan in dependency order — not just top to bottom — so upstream work is always done before anything that builds on it.

Each story includes **measurable acceptance criteria** that the agent uses to verify its own work. The plan command enforces that criteria are testable and observable (e.g. "exits with code 0", "writes output to `data/results.json`") rather than vague ("make it robust").

For local development without building:

```bash
pnpm tsx src/cli.ts run tickets.json
pnpm tsx src/cli.ts run --ticket "Add login page"
pnpm tsx src/cli.ts resume
pnpm tsx src/cli.ts status
pnpm tsx src/cli.ts report
pnpm tsx src/cli.ts plan "Build a local todo CLI"
pnpm tsx src/cli.ts doctor
```

To expose `miniorg` globally:

```bash
pnpm build
npm link
miniorg run tickets.json
```

## CLI Reference

```bash
miniorg --help
miniorg plan --help
miniorg run --help
miniorg resume --help
miniorg status --help
miniorg report --help
miniorg init --help
miniorg config --help
miniorg doctor --help
```

Help snapshot files are tracked in `docs/help/miniorg-*.txt`.

## Ticket Format

Tickets are defined in a JSON file with the following shape:

```json
{
  "tickets": [
    {
      "id": "PROJ-1",
      "title": "Short title",
      "description": "Detailed description of the work",
      "acceptanceCriteria": ["Criterion 1", "Criterion 2"],
      "dependsOn": ["OTHER-ID"],
      "priority": 10
    }
  ]
}
```

| Field | Required | Description |
|---|---|---|
| `id` | yes | Unique ticket identifier |
| `title` | yes | Short human-readable title |
| `description` | yes | Detailed description of the work |
| `acceptanceCriteria` | no | List of measurable acceptance criteria |
| `dependsOn` | no | IDs of tickets that must complete first |
| `priority` | no | Non-negative integer; higher = processed first among peers |

The queue uses topological sort (Kahn's algorithm) to order tickets by dependencies. Tickets with equal dependency depth are ordered by priority. Dependency cycles are detected and rejected.

## Queue Lifecycle

```
queued ──► in_progress ──► done
                │
                └──► failed
                       │
queued ──────────────► skipped  (when a dependency fails)
```

Checkpoints are saved to `.miniorg/checkpoints/<batchId>.json` after queue creation and can be resumed with `miniorg resume`.

## Agent Integration

MiniOrg uses the Claude CLI (`claude -p`) to run agentic sessions for each ticket. Each ticket goes through up to two phases:

1. **BUILD** — A full agentic session where Claude reads code, implements changes, writes tests, and fixes issues iteratively. Uses tools: `Bash`, `Read`, `Edit`, `Write`, `Glob`, `Grep`. Default: 80 max turns.

2. **VALIDATE** (optional) — A second agent pass that reviews the implementation against acceptance criteria. Uses read-only tools: `Bash`, `Read`, `Glob`, `Grep`. Default: 20 max turns.

### How it works

The agent session wrapper spawns `claude -p` with `--output-format json`, writes the prompt to stdin, and parses the structured JSON response. This avoids argument length limits and provides structured result data (turn count, duration, error status).

The batch orchestration loop processes tickets sequentially, checkpointing after each one. Cross-ticket context (previously completed tickets) is injected into each ticket's prompt so the agent can build on earlier work.

Configurable failure strategies control what happens when a ticket fails: `skip-dependents` (default) cascades skips to dependent tickets, `abort` stops the batch, and `continue` keeps processing regardless.

## Configuration

MiniOrg uses the Claude CLI for all LLM operations (both `plan` and `run`). No API keys are required — Claude authenticates via OAuth (Claude Max subscription).

### Prerequisites

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI installed and authenticated
- Run `miniorg doctor` to verify Claude CLI availability

### Global config (optional)

MiniOrg supports a global config file for optional settings managed via `miniorg init` and `miniorg config`.

Global config path:

- Linux/macOS: `$XDG_CONFIG_HOME/miniorg/config.json` (fallback: `~/.config/miniorg/config.json`)
- Windows: `%APPDATA%/miniorg/config.json`

## Project Structure

```
src/
├── cli.ts                  CLI command definitions (commander.js)
├── runCommand.ts           run/resume command logic
├── statusCommand.ts        Batch progress display
├── reportCommand.ts        Batch report display (markdown/JSON)
├── planCommand.ts          LLM-powered plan generation
├── doctorCommand.ts        Config health checks (incl. Claude CLI)
├── configCommand.ts        Config get/set/list/unset
├── initCommand.ts          Config file bootstrap
├── tickets/
│   ├── types.ts            Ticket, TicketInput, TicketSource types + Zod schemas
│   ├── jsonSource.ts       Load tickets from JSON file
│   ├── planSource.ts       Load tickets from plan files (auto-discovery)
│   ├── cliSource.ts        Single ticket from CLI args
│   ├── jiraSource.ts       Jira source (stub, not yet implemented)
│   ├── queue.ts            Dependency ordering, status tracking, batch summary
│   ├── checkpoint.ts       Save/resume queue state to disk
│   └── index.ts            Barrel re-exports
├── agent/
│   ├── types.ts            ProjectContext shared type
│   ├── session.ts          Claude CLI wrapper (spawn claude -p with JSON output)
│   ├── buildPhase.ts       BUILD phase: prompt generation + session execution
│   ├── validatePhase.ts    VALIDATE phase: QA review prompt + session execution
│   └── index.ts            Barrel re-exports
├── config/
│   └── globalConfig.ts     XDG-aware config file management
├── llm/
│   ├── client.ts           LLM client interface and types
│   ├── claudeClient.ts     Claude CLI LLM client implementation
│   ├── structuredValidation.ts  Retry + Zod validation loop
│   ├── prompts/            Markdown prompt files
│   └── schemas/            Zod output schemas
├── orchestrator/
│   ├── runContext.ts       Run tracking, phase timing, artifact recording
│   ├── batchRunner.ts      Batch execution loop with checkpoint/resume
│   └── batchReport.ts      Batch report generation, persistence, formatting
└── tools/                  Filesystem, process runner, guardrails, timeouts
```

## Development

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Troubleshooting

- **`doctor` reports Claude CLI not found:**
  Install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and authenticate.
- **Corrupt global config:**
  Back up and recreate: `mv <path>/config.json <path>/config.json.bak && miniorg init`.
- **No checkpoints found on resume:**
  Run `miniorg run <tickets.json>` first to create a checkpoint.
- **Dependency cycle detected:**
  Check `dependsOn` fields in your ticket file for circular references.
- **No reports found:**
  Run `miniorg run <tickets.json>` first. Reports are generated at `.miniorg/reports/<batchId>.json` after each batch completes.
