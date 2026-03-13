import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { runBatch } from '../src/orchestrator/batchRunner.js';
import type { BatchRunDeps } from '../src/orchestrator/batchRunner.js';
import { createQueue } from '../src/tickets/queue.js';
import type { TicketQueue } from '../src/tickets/queue.js';
import type { TicketInput } from '../src/tickets/types.js';
import type { AgentSessionResult } from '../src/agent/session.js';
import type { BuildPhaseConfig } from '../src/agent/buildPhase.js';
import type { ValidatePhaseConfig } from '../src/agent/validatePhase.js';
import type { BatchReport } from '../src/orchestrator/batchReport.js';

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

function successResult(
  overrides: Partial<AgentSessionResult> = {}
): AgentSessionResult {
  return {
    result: 'Implementation complete',
    durationMs: 5000,
    turnCount: 10,
    isError: false,
    ...overrides
  };
}

function createMockDeps(overrides: Partial<BatchRunDeps> = {}): BatchRunDeps & {
  buildCalls: BuildPhaseConfig[];
  validateCalls: ValidatePhaseConfig[];
  checkpointCalls: TicketQueue[];
  reportCalls: BatchReport[];
} {
  const buildCalls: BuildPhaseConfig[] = [];
  const validateCalls: ValidatePhaseConfig[] = [];
  const checkpointCalls: TicketQueue[] = [];
  const reportCalls: BatchReport[] = [];

  return {
    buildCalls,
    validateCalls,
    checkpointCalls,
    reportCalls,
    runBuild:
      overrides.runBuild ??
      (async (config) => {
        buildCalls.push(config);
        return successResult();
      }),
    runValidate:
      overrides.runValidate ??
      (async (config) => {
        validateCalls.push(config);
        return successResult({
          result: 'Validation passed',
          turnCount: 3,
          durationMs: 2000
        });
      }),
    checkpoint:
      overrides.checkpoint ??
      (async (queue) => {
        checkpointCalls.push(structuredClone(queue));
        return '/tmp/checkpoint.json';
      }),
    writeReport:
      overrides.writeReport ??
      (async (report) => {
        reportCalls.push(structuredClone(report));
        return '/tmp/report.json';
      })
  };
}

function makeQueue(inputs: TicketInput[]): TicketQueue {
  return createQueue(inputs, 'test-batch');
}

describe('runBatch', () => {
  it('executes a single ticket through BUILD phase', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    const result = await runBatch(
      { queue, workspaceRoot: '/test', output },
      deps
    );

    expect(deps.buildCalls).toHaveLength(1);
    expect(deps.buildCalls[0]?.ticket.id).toBe('T-1');
    expect(result.summary.done).toBe(1);
    expect(result.summary.failed).toBe(0);
  });

  it('marks ticket as done with result', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    const ticket = queue.tickets.find((t) => t.id === 'T-1');
    expect(ticket?.status).toBe('done');
    expect(ticket?.result?.summary).toBe('Implementation complete');
    expect(ticket?.result?.agentTurns).toBe(10);
    expect(ticket?.result?.durationMs).toBe(5000);
  });

  it('checkpoints after each ticket', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'First', description: 'First ticket' },
      { id: 'T-2', title: 'Second', description: 'Second ticket' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    expect(deps.checkpointCalls).toHaveLength(2);
    // First checkpoint: T-1 done, T-2 not yet started
    const first = deps.checkpointCalls[0];
    expect(first?.tickets.find((t) => t.id === 'T-1')?.status).toBe('done');
    expect(first?.tickets.find((t) => t.id === 'T-2')?.status).toBe('queued');
    // Second checkpoint: both done
    const second = deps.checkpointCalls[1];
    expect(second?.tickets.find((t) => t.id === 'T-1')?.status).toBe('done');
    expect(second?.tickets.find((t) => t.id === 'T-2')?.status).toBe('done');
  });

  it('executes tickets in dependency order', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      {
        id: 'T-2',
        title: 'Second',
        description: 'Depends on T-1',
        dependsOn: ['T-1']
      },
      { id: 'T-1', title: 'First', description: 'No deps' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    expect(deps.buildCalls[0]?.ticket.id).toBe('T-1');
    expect(deps.buildCalls[1]?.ticket.id).toBe('T-2');
  });

  it('runs VALIDATE phase when enabled', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch(
      { queue, workspaceRoot: '/test', validate: true, output },
      deps
    );

    expect(deps.validateCalls).toHaveLength(1);
    expect(deps.validateCalls[0]?.ticket.id).toBe('T-1');
    expect(deps.validateCalls[0]?.buildSummary).toBe('Implementation complete');
  });

  it('skips VALIDATE when disabled (default)', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    expect(deps.validateCalls).toHaveLength(0);
  });

  it('handles build failure with skip-dependents strategy', async () => {
    const { output, read } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'First', description: 'Will fail' },
      {
        id: 'T-2',
        title: 'Second',
        description: 'Depends on T-1',
        dependsOn: ['T-1']
      }
    ]);
    const deps = createMockDeps({
      runBuild: async (config) => {
        if (config.ticket.id === 'T-1') throw new Error('Build failed');
        return successResult();
      }
    });

    const result = await runBatch(
      { queue, workspaceRoot: '/test', failureStrategy: 'skip-dependents', output },
      deps
    );

    expect(result.summary.failed).toBe(1);
    expect(result.summary.skipped).toBe(1);
    expect(queue.tickets.find((t) => t.id === 'T-1')?.status).toBe('failed');
    expect(queue.tickets.find((t) => t.id === 'T-2')?.status).toBe('skipped');
    expect(read()).toContain('[SKIPPED]');
  });

  it('handles build failure with abort strategy', async () => {
    const { output, read } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Will fail', description: 'Fails' },
      { id: 'T-2', title: 'Never runs', description: 'Should not execute' }
    ]);
    const deps = createMockDeps({
      runBuild: async () => {
        throw new Error('Build failed');
      }
    });

    const result = await runBatch(
      { queue, workspaceRoot: '/test', failureStrategy: 'abort', output },
      deps
    );

    expect(result.summary.failed).toBe(1);
    expect(result.summary.queued).toBe(1);
    expect(read()).toContain('[ABORT]');
  });

  it('handles build failure with continue strategy', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Will fail', description: 'Fails' },
      { id: 'T-2', title: 'Still runs', description: 'Independent' }
    ]);
    const deps = createMockDeps({
      runBuild: async (config) => {
        if (config.ticket.id === 'T-1') throw new Error('Build failed');
        return successResult();
      }
    });

    const result = await runBatch(
      { queue, workspaceRoot: '/test', failureStrategy: 'continue', output },
      deps
    );

    expect(result.summary.failed).toBe(1);
    expect(result.summary.done).toBe(1);
    expect(queue.tickets.find((t) => t.id === 'T-2')?.status).toBe('done');
  });

  it('accumulates cross-ticket context', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'First', description: 'First ticket' },
      { id: 'T-2', title: 'Second', description: 'Second ticket' }
    ]);
    const buildCalls: BuildPhaseConfig[] = [];
    const deps = createMockDeps({
      runBuild: async (config) => {
        buildCalls.push(config);
        return successResult({ result: `Done with ${config.ticket.id}` });
      }
    });

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    // First ticket has no completed context
    expect(buildCalls[0]?.context.completedTickets ?? []).toHaveLength(0);
    // Second ticket's context includes the first ticket's completion
    const secondCtx = buildCalls[1]?.context;
    expect(secondCtx?.completedTickets).toHaveLength(1);
    expect(secondCtx?.completedTickets?.[0]?.id).toBe('T-1');
    expect(secondCtx?.completedTickets?.[0]?.summary).toBe('Done with T-1');
  });

  it('pre-populates context from already-done tickets on resume', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Already done', description: 'Was done before' },
      {
        id: 'T-2',
        title: 'Still queued',
        description: 'Needs work',
        dependsOn: ['T-1']
      }
    ]);
    // Simulate T-1 already done (resume scenario)
    const t1 = queue.tickets.find((t) => t.id === 'T-1');
    if (t1 !== undefined) {
      t1.status = 'done';
      t1.result = {
        changedFiles: [],
        summary: 'Previous implementation',
        agentTurns: 5,
        durationMs: 3000
      };
    }

    const buildCalls: BuildPhaseConfig[] = [];
    const deps = createMockDeps({
      runBuild: async (config) => {
        buildCalls.push(config);
        return successResult();
      }
    });

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    // Only T-2 should be built (T-1 is already done)
    expect(buildCalls).toHaveLength(1);
    expect(buildCalls[0]?.ticket.id).toBe('T-2');
    // T-2's context should include T-1 as a completed ticket
    expect(buildCalls[0]?.context.completedTickets).toHaveLength(1);
    expect(buildCalls[0]?.context.completedTickets?.[0]?.id).toBe('T-1');
    expect(buildCalls[0]?.context.completedTickets?.[0]?.summary).toBe(
      'Previous implementation'
    );
  });

  it('logs ticket progress', async () => {
    const { output, read } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    expect(read()).toContain('[TICKET] T-1');
    expect(read()).toContain('[DONE] T-1');
    expect(read()).toContain('[BATCH] Complete');
  });

  it('handles already-complete queue', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Done', description: 'Already done' }
    ]);
    const t = queue.tickets.find((t) => t.id === 'T-1');
    if (t !== undefined) {
      t.status = 'done';
      t.result = {
        changedFiles: [],
        summary: 'done',
        agentTurns: 0,
        durationMs: 0
      };
    }
    const deps = createMockDeps();

    const result = await runBatch(
      { queue, workspaceRoot: '/test', output },
      deps
    );

    expect(deps.buildCalls).toHaveLength(0);
    expect(result.summary.done).toBe(1);
  });

  it('passes maxTurnsPerTicket to build phase', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch(
      { queue, workspaceRoot: '/test', maxTurnsPerTicket: 50, output },
      deps
    );

    expect(deps.buildCalls[0]?.maxTurns).toBe(50);
  });

  it('passes timeoutMsPerTicket to build and validate phases', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch(
      {
        queue,
        workspaceRoot: '/test',
        timeoutMsPerTicket: 60000,
        validate: true,
        output
      },
      deps
    );

    expect(deps.buildCalls[0]?.timeoutMs).toBe(60000);
    expect(deps.validateCalls[0]?.timeoutMs).toBe(60000);
  });

  it('does not include maxTurns when not specified', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    expect(deps.buildCalls[0]).not.toHaveProperty('maxTurns');
  });

  it('passes workspace root to build context', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/my/project', output }, deps);

    expect(deps.buildCalls[0]?.context.workspaceRoot).toBe('/my/project');
  });

  it('treats build isError as failure', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps({
      runBuild: async () =>
        successResult({ isError: true, result: 'Max turns reached' })
    });

    const result = await runBatch(
      { queue, workspaceRoot: '/test', output },
      deps
    );

    expect(result.summary.failed).toBe(1);
    expect(queue.tickets.find((t) => t.id === 'T-1')?.status).toBe('failed');
  });

  it('uses skip-dependents as default failure strategy', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Fails', description: 'Will fail' },
      {
        id: 'T-2',
        title: 'Dependent',
        description: 'Depends on T-1',
        dependsOn: ['T-1']
      }
    ]);
    const deps = createMockDeps({
      runBuild: async () => {
        throw new Error('fail');
      }
    });

    const result = await runBatch(
      { queue, workspaceRoot: '/test', output },
      deps
    );

    expect(result.summary.skipped).toBe(1);
  });

  it('passes checkpointBasePath to checkpoint function', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    let capturedBasePath: string | undefined;
    const deps = createMockDeps({
      checkpoint: async (_queue, basePath) => {
        capturedBasePath = basePath;
        return '/tmp/cp.json';
      }
    });

    await runBatch(
      { queue, workspaceRoot: '/test', checkpointBasePath: '/my/base', output },
      deps
    );

    expect(capturedBasePath).toBe('/my/base');
  });

  it('checkpoints on abort before breaking', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Fails', description: 'Will fail' },
      { id: 'T-2', title: 'Untouched', description: 'Never runs' }
    ]);
    const deps = createMockDeps({
      runBuild: async () => {
        throw new Error('fail');
      }
    });

    await runBatch(
      { queue, workspaceRoot: '/test', failureStrategy: 'abort', output },
      deps
    );

    // Should checkpoint once (for the failed ticket)
    expect(deps.checkpointCalls).toHaveLength(1);
    expect(
      deps.checkpointCalls[0]?.tickets.find((t) => t.id === 'T-1')?.status
    ).toBe('failed');
  });

  it('logs failure details', async () => {
    const { output, read } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Fails', description: 'Will fail' }
    ]);
    const deps = createMockDeps({
      runBuild: async () => {
        throw new Error('Something went wrong');
      }
    });

    await runBatch(
      { queue, workspaceRoot: '/test', failureStrategy: 'continue', output },
      deps
    );

    expect(read()).toContain('[FAILED] T-1: Something went wrong');
  });

  it('handles non-Error throw in build phase', async () => {
    const { output, read } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Fails', description: 'Will fail' }
    ]);
    const deps = createMockDeps({
      runBuild: async () => {
        throw 'string error';
      }
    });

    await runBatch(
      { queue, workspaceRoot: '/test', failureStrategy: 'continue', output },
      deps
    );

    expect(read()).toContain('[FAILED] T-1: string error');
    expect(queue.tickets.find((t) => t.id === 'T-1')?.status).toBe('failed');
  });

  it('writes batch report at end of execution', async () => {
    const { output } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    const result = await runBatch(
      { queue, workspaceRoot: '/test', output },
      deps
    );

    expect(deps.reportCalls).toHaveLength(1);
    expect(deps.reportCalls[0]?.batchId).toBe('test-batch');
    expect(deps.reportCalls[0]?.summary.done).toBe(1);
    expect(result.reportPath).toBe('/tmp/report.json');
  });

  it('logs report path', async () => {
    const { output, read } = createWritableBuffer();
    const queue = makeQueue([
      { id: 'T-1', title: 'Login', description: 'Add login' }
    ]);
    const deps = createMockDeps();

    await runBatch({ queue, workspaceRoot: '/test', output }, deps);

    expect(read()).toContain('[REPORT]');
  });
});
