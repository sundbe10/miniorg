import { describe, expect, it } from 'vitest';
import { TicketBatchFileSchema, TicketInputSchema } from '../src/tickets/types.js';
import {
  createQueue,
  isComplete,
  markDone,
  markFailed,
  markInProgress,
  nextTicket,
  readyTickets,
  skipDependentsOf,
  summarize
} from '../src/tickets/queue.js';
import type { TicketInput, TicketResult } from '../src/tickets/types.js';

const MINIMAL_INPUT: TicketInput = {
  id: 'T-1',
  title: 'Add login',
  description: 'Implement user login'
};

const FULL_INPUT: TicketInput = {
  id: 'T-2',
  title: 'Add dashboard',
  description: 'Implement dashboard page',
  acceptanceCriteria: ['Dashboard renders user data on load'],
  dependsOn: ['T-1'],
  priority: 5
};

function makeResult(overrides?: Partial<TicketResult>): TicketResult {
  return {
    changedFiles: ['src/login.ts'],
    summary: 'Implemented login',
    agentTurns: 12,
    durationMs: 30000,
    ...overrides
  };
}

describe('TicketInputSchema', () => {
  it('validates a minimal ticket input', () => {
    const result = TicketInputSchema.safeParse(MINIMAL_INPUT);
    expect(result.success).toBe(true);
  });

  it('validates a full ticket input', () => {
    const result = TicketInputSchema.safeParse(FULL_INPUT);
    expect(result.success).toBe(true);
  });

  it('rejects empty id', () => {
    const result = TicketInputSchema.safeParse({ ...MINIMAL_INPUT, id: '' });
    expect(result.success).toBe(false);
  });

  it('rejects empty title', () => {
    const result = TicketInputSchema.safeParse({ ...MINIMAL_INPUT, title: '' });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = TicketInputSchema.safeParse({
      ...MINIMAL_INPUT,
      unexpected: true
    });
    expect(result.success).toBe(false);
  });

  it('rejects negative priority', () => {
    const result = TicketInputSchema.safeParse({
      ...MINIMAL_INPUT,
      priority: -1
    });
    expect(result.success).toBe(false);
  });

  it('rejects non-integer priority', () => {
    const result = TicketInputSchema.safeParse({
      ...MINIMAL_INPUT,
      priority: 1.5
    });
    expect(result.success).toBe(false);
  });
});

describe('TicketBatchFileSchema', () => {
  it('validates a batch file with one ticket', () => {
    const result = TicketBatchFileSchema.safeParse({
      tickets: [MINIMAL_INPUT]
    });
    expect(result.success).toBe(true);
  });

  it('rejects empty tickets array', () => {
    const result = TicketBatchFileSchema.safeParse({ tickets: [] });
    expect(result.success).toBe(false);
  });

  it('rejects missing tickets field', () => {
    const result = TicketBatchFileSchema.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe('createQueue', () => {
  it('creates a queue from valid inputs', () => {
    const queue = createQueue([MINIMAL_INPUT], 'test-batch');
    expect(queue.batchId).toBe('test-batch');
    expect(queue.tickets).toHaveLength(1);
    expect(queue.order).toEqual(['T-1']);
    expect(queue.tickets[0]?.status).toBe('queued');
  });

  it('generates a batchId when not provided', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    expect(queue.batchId).toBeTruthy();
    expect(queue.batchId.length).toBeGreaterThan(0);
  });

  it('orders tickets respecting dependencies', () => {
    const queue = createQueue([FULL_INPUT, MINIMAL_INPUT]);
    expect(queue.order).toEqual(['T-1', 'T-2']);
  });

  it('respects priority for independent tickets', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'Low priority', description: 'desc', priority: 1 },
      { id: 'B', title: 'High priority', description: 'desc', priority: 10 },
      { id: 'C', title: 'Mid priority', description: 'desc', priority: 5 }
    ];
    const queue = createQueue(inputs);
    expect(queue.order).toEqual(['B', 'C', 'A']);
  });

  it('rejects duplicate ticket IDs', () => {
    expect(() =>
      createQueue([MINIMAL_INPUT, { ...MINIMAL_INPUT, title: 'Different' }])
    ).toThrow('Duplicate ticket IDs: T-1');
  });

  it('rejects missing dependency references', () => {
    const input: TicketInput = {
      id: 'T-3',
      title: 'Orphan',
      description: 'Depends on nonexistent',
      dependsOn: ['T-999']
    };
    expect(() => createQueue([input])).toThrow(
      'Ticket "T-3" depends on "T-999" which is not in the batch'
    );
  });

  it('detects dependency cycles', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'A', description: 'd', dependsOn: ['B'] },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] }
    ];
    expect(() => createQueue(inputs)).toThrow('Dependency cycle detected');
  });

  it('detects three-node cycles', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'A', description: 'd', dependsOn: ['C'] },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] },
      { id: 'C', title: 'C', description: 'd', dependsOn: ['B'] }
    ];
    expect(() => createQueue(inputs)).toThrow('Dependency cycle detected');
  });

  it('rejects empty input', () => {
    expect(() => createQueue([])).toThrow('Cannot create queue with zero tickets');
  });

  it('handles complex dependency graphs', () => {
    const inputs: TicketInput[] = [
      { id: 'D', title: 'D', description: 'd', dependsOn: ['B', 'C'] },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] },
      { id: 'C', title: 'C', description: 'd', dependsOn: ['A'] },
      { id: 'A', title: 'A', description: 'd' }
    ];
    const queue = createQueue(inputs);
    const aIdx = queue.order.indexOf('A');
    const bIdx = queue.order.indexOf('B');
    const cIdx = queue.order.indexOf('C');
    const dIdx = queue.order.indexOf('D');
    expect(aIdx).toBeLessThan(bIdx);
    expect(aIdx).toBeLessThan(cIdx);
    expect(bIdx).toBeLessThan(dIdx);
    expect(cIdx).toBeLessThan(dIdx);
  });
});

describe('readyTickets', () => {
  it('returns tickets with no dependencies', () => {
    const queue = createQueue([MINIMAL_INPUT, FULL_INPUT]);
    const ready = readyTickets(queue);
    expect(ready).toHaveLength(1);
    expect(ready[0]?.id).toBe('T-1');
  });

  it('returns tickets whose dependencies are done', () => {
    const queue = createQueue([MINIMAL_INPUT, FULL_INPUT]);
    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', makeResult());
    const ready = readyTickets(queue);
    expect(ready).toHaveLength(1);
    expect(ready[0]?.id).toBe('T-2');
  });

  it('excludes tickets with pending dependencies', () => {
    const queue = createQueue([MINIMAL_INPUT, FULL_INPUT]);
    const ready = readyTickets(queue);
    expect(ready.map((t) => t.id)).not.toContain('T-2');
  });

  it('excludes in_progress tickets', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    expect(readyTickets(queue)).toHaveLength(0);
  });
});

describe('nextTicket', () => {
  it('returns the first ready ticket', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    const ticket = nextTicket(queue);
    expect(ticket?.id).toBe('T-1');
  });

  it('returns undefined when no tickets are ready', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    expect(nextTicket(queue)).toBeUndefined();
  });
});

describe('queue status transitions', () => {
  it('marks ticket in_progress', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    expect(queue.tickets[0]?.status).toBe('in_progress');
  });

  it('marks ticket done with result', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    const result = makeResult();
    markDone(queue, 'T-1', result);
    expect(queue.tickets[0]?.status).toBe('done');
    expect(queue.tickets[0]?.result).toEqual(result);
  });

  it('marks ticket failed with error', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    markFailed(queue, 'T-1', new Error('build broke'));
    expect(queue.tickets[0]?.status).toBe('failed');
    expect(queue.tickets[0]?.result?.error).toBe('build broke');
  });

  it('rejects marking queued ticket as done', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    expect(() => markDone(queue, 'T-1', makeResult())).toThrow(
      'current status is "queued"'
    );
  });

  it('rejects marking done ticket as in_progress', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', makeResult());
    expect(() => markInProgress(queue, 'T-1')).toThrow(
      'current status is "done"'
    );
  });

  it('rejects marking queued ticket as failed', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    expect(() => markFailed(queue, 'T-1', 'error')).toThrow(
      'current status is "queued"'
    );
  });

  it('throws for unknown ticket id', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    expect(() => markInProgress(queue, 'NOPE')).toThrow(
      'Ticket "NOPE" not found'
    );
  });

  it('updates updatedAt on status change', async () => {
    const queue = createQueue([MINIMAL_INPUT]);
    const before = queue.updatedAt;
    // Ensure wall clock advances past the ISO string resolution
    await new Promise((resolve) => setTimeout(resolve, 5));
    markInProgress(queue, 'T-1');
    expect(queue.updatedAt).not.toBe(before);
  });
});

describe('skipDependentsOf', () => {
  it('skips direct dependents', () => {
    const queue = createQueue([MINIMAL_INPUT, FULL_INPUT]);
    markInProgress(queue, 'T-1');
    markFailed(queue, 'T-1', 'error');
    const skipped = skipDependentsOf(queue, 'T-1');
    expect(skipped).toEqual(['T-2']);
    expect(queue.tickets.find((t) => t.id === 'T-2')?.status).toBe('skipped');
  });

  it('skips transitive dependents', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'A', description: 'd' },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] },
      { id: 'C', title: 'C', description: 'd', dependsOn: ['B'] }
    ];
    const queue = createQueue(inputs);
    markInProgress(queue, 'A');
    markFailed(queue, 'A', 'error');
    const skipped = skipDependentsOf(queue, 'A');
    expect(skipped).toContain('B');
    expect(skipped).toContain('C');
  });

  it('returns empty for leaf tickets', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    const skipped = skipDependentsOf(queue, 'T-1');
    expect(skipped).toEqual([]);
  });

  it('does not skip already-done tickets', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'A', description: 'd' },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] }
    ];
    const queue = createQueue(inputs);
    markInProgress(queue, 'A');
    markDone(queue, 'A', makeResult());
    markInProgress(queue, 'B');
    markDone(queue, 'B', makeResult());
    // Now try to skip dependents of A — B is already done
    const skipped = skipDependentsOf(queue, 'A');
    expect(skipped).toEqual([]);
  });
});

describe('isComplete', () => {
  it('returns false when tickets are queued', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    expect(isComplete(queue)).toBe(false);
  });

  it('returns false when tickets are in_progress', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    expect(isComplete(queue)).toBe(false);
  });

  it('returns true when all tickets are done', () => {
    const queue = createQueue([MINIMAL_INPUT]);
    markInProgress(queue, 'T-1');
    markDone(queue, 'T-1', makeResult());
    expect(isComplete(queue)).toBe(true);
  });

  it('returns true when tickets are mixed done/failed/skipped', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'A', description: 'd' },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] }
    ];
    const queue = createQueue(inputs);
    markInProgress(queue, 'A');
    markFailed(queue, 'A', 'error');
    skipDependentsOf(queue, 'A');
    expect(isComplete(queue)).toBe(true);
  });
});

describe('summarize', () => {
  it('produces correct counts for fresh queue', () => {
    const queue = createQueue([MINIMAL_INPUT, FULL_INPUT]);
    const summary = summarize(queue);
    expect(summary.total).toBe(2);
    expect(summary.queued).toBe(2);
    expect(summary.done).toBe(0);
    expect(summary.failed).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.inProgress).toBe(0);
  });

  it('produces correct counts after progress', () => {
    const inputs: TicketInput[] = [
      { id: 'A', title: 'A', description: 'd' },
      { id: 'B', title: 'B', description: 'd', dependsOn: ['A'] },
      { id: 'C', title: 'C', description: 'd', dependsOn: ['A'] }
    ];
    const queue = createQueue(inputs);
    markInProgress(queue, 'A');
    markDone(queue, 'A', makeResult());
    markInProgress(queue, 'B');
    markFailed(queue, 'B', 'error');
    skipDependentsOf(queue, 'B');

    const summary = summarize(queue);
    expect(summary.done).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.queued).toBe(1);
    expect(summary.tickets).toHaveLength(3);
  });

  it('lists tickets in dependency order', () => {
    const queue = createQueue([FULL_INPUT, MINIMAL_INPUT]);
    const summary = summarize(queue);
    expect(summary.tickets.map((t) => t.id)).toEqual(['T-1', 'T-2']);
  });
});
