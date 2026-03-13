import { randomUUID } from 'node:crypto';
import type { Ticket, TicketInput, TicketResult, TicketStatus } from './types.js';

export type TicketQueue = {
  batchId: string;
  tickets: Ticket[];
  order: string[];
  createdAt: string;
  updatedAt: string;
};

export type BatchSummary = {
  batchId: string;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  queued: number;
  inProgress: number;
  tickets: Array<{ id: string; title: string; status: TicketStatus }>;
};

function findTicket(queue: TicketQueue, id: string): Ticket {
  const ticket = queue.tickets.find((t) => t.id === id);
  if (ticket === undefined) {
    throw new Error(`Ticket "${id}" not found in queue`);
  }
  return ticket;
}

function topologicalSort(tickets: Ticket[]): string[] {
  const idSet = new Set(tickets.map((t) => t.id));

  for (const ticket of tickets) {
    if (ticket.dependsOn === undefined) continue;
    for (const dep of ticket.dependsOn) {
      if (!idSet.has(dep)) {
        throw new Error(
          `Ticket "${ticket.id}" depends on "${dep}" which is not in the batch`
        );
      }
    }
  }

  const inDegree = new Map<string, number>();
  for (const ticket of tickets) {
    inDegree.set(ticket.id, ticket.dependsOn?.length ?? 0);
  }

  const dependents = new Map<string, string[]>();
  for (const ticket of tickets) {
    if (ticket.dependsOn === undefined) continue;
    for (const dep of ticket.dependsOn) {
      const list = dependents.get(dep);
      if (list !== undefined) {
        list.push(ticket.id);
      } else {
        dependents.set(dep, [ticket.id]);
      }
    }
  }

  const priorityMap = new Map(tickets.map((t) => [t.id, t.priority ?? 0]));
  const sortByPriority = (a: string, b: string): number =>
    (priorityMap.get(b) ?? 0) - (priorityMap.get(a) ?? 0);

  const ready: string[] = [];
  for (const [id, degree] of inDegree) {
    if (degree === 0) {
      ready.push(id);
    }
  }
  ready.sort(sortByPriority);

  const sorted: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift();
    if (current === undefined) break;

    sorted.push(current);

    const deps = dependents.get(current);
    if (deps !== undefined) {
      for (const dep of deps) {
        const newDegree = (inDegree.get(dep) ?? 1) - 1;
        inDegree.set(dep, newDegree);
        if (newDegree === 0) {
          ready.push(dep);
          ready.sort(sortByPriority);
        }
      }
    }
  }

  if (sorted.length !== tickets.length) {
    const remaining = tickets
      .filter((t) => !sorted.includes(t.id))
      .map((t) => t.id);
    throw new Error(
      `Dependency cycle detected involving tickets: ${remaining.join(', ')}`
    );
  }

  return sorted;
}

function inputToTicket(input: TicketInput): Ticket {
  return {
    id: input.id,
    title: input.title,
    description: input.description,
    ...(input.acceptanceCriteria !== undefined
      ? { acceptanceCriteria: input.acceptanceCriteria }
      : {}),
    ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    status: 'queued'
  };
}

export function createQueue(inputs: TicketInput[], batchId?: string): TicketQueue {
  if (inputs.length === 0) {
    throw new Error('Cannot create queue with zero tickets');
  }

  const ids = inputs.map((i) => i.id);
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== ids.length) {
    const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
    throw new Error(`Duplicate ticket IDs: ${[...new Set(duplicates)].join(', ')}`);
  }

  const tickets = inputs.map(inputToTicket);
  const order = topologicalSort(tickets);
  const now = new Date().toISOString();

  return {
    batchId: batchId ?? randomUUID(),
    tickets,
    order,
    createdAt: now,
    updatedAt: now
  };
}

export function readyTickets(queue: TicketQueue): Ticket[] {
  const doneIds = new Set(
    queue.tickets.filter((t) => t.status === 'done').map((t) => t.id)
  );

  return queue.order
    .map((id) => findTicket(queue, id))
    .filter((ticket) => {
      if (ticket.status !== 'queued') return false;
      if (ticket.dependsOn === undefined) return true;
      return ticket.dependsOn.every((dep) => doneIds.has(dep));
    });
}

export function nextTicket(queue: TicketQueue): Ticket | undefined {
  const ready = readyTickets(queue);
  return ready.length > 0 ? ready[0] : undefined;
}

export function markInProgress(queue: TicketQueue, ticketId: string): void {
  const ticket = findTicket(queue, ticketId);
  if (ticket.status !== 'queued') {
    throw new Error(
      `Cannot mark ticket "${ticketId}" as in_progress: current status is "${ticket.status}"`
    );
  }
  ticket.status = 'in_progress';
  queue.updatedAt = new Date().toISOString();
}

export function markDone(
  queue: TicketQueue,
  ticketId: string,
  result: TicketResult
): void {
  const ticket = findTicket(queue, ticketId);
  if (ticket.status !== 'in_progress') {
    throw new Error(
      `Cannot mark ticket "${ticketId}" as done: current status is "${ticket.status}"`
    );
  }
  ticket.status = 'done';
  ticket.result = result;
  queue.updatedAt = new Date().toISOString();
}

export function markFailed(
  queue: TicketQueue,
  ticketId: string,
  error: unknown
): void {
  const ticket = findTicket(queue, ticketId);
  if (ticket.status !== 'in_progress') {
    throw new Error(
      `Cannot mark ticket "${ticketId}" as failed: current status is "${ticket.status}"`
    );
  }
  const errorMessage = error instanceof Error ? error.message : String(error);
  ticket.status = 'failed';
  ticket.result = {
    changedFiles: [],
    summary: '',
    agentTurns: 0,
    durationMs: 0,
    error: errorMessage
  };
  queue.updatedAt = new Date().toISOString();
}

export function skipDependentsOf(queue: TicketQueue, ticketId: string): string[] {
  const skipped: string[] = [];
  const toProcess = [ticketId];

  while (toProcess.length > 0) {
    const currentId = toProcess.shift();
    if (currentId === undefined) break;

    for (const ticket of queue.tickets) {
      if (ticket.status !== 'queued') continue;
      if (ticket.dependsOn === undefined) continue;
      if (!ticket.dependsOn.includes(currentId)) continue;

      ticket.status = 'skipped';
      skipped.push(ticket.id);
      toProcess.push(ticket.id);
    }
  }

  if (skipped.length > 0) {
    queue.updatedAt = new Date().toISOString();
  }

  return skipped;
}

export function isComplete(queue: TicketQueue): boolean {
  return queue.tickets.every(
    (t) => t.status === 'done' || t.status === 'failed' || t.status === 'skipped'
  );
}

export function summarize(queue: TicketQueue): BatchSummary {
  let done = 0;
  let failed = 0;
  let skipped = 0;
  let queued = 0;
  let inProgress = 0;

  for (const ticket of queue.tickets) {
    if (ticket.status === 'done') done += 1;
    else if (ticket.status === 'failed') failed += 1;
    else if (ticket.status === 'skipped') skipped += 1;
    else if (ticket.status === 'queued') queued += 1;
    else if (ticket.status === 'in_progress') inProgress += 1;
  }

  return {
    batchId: queue.batchId,
    total: queue.tickets.length,
    done,
    failed,
    skipped,
    queued,
    inProgress,
    tickets: queue.order.map((id) => {
      const ticket = findTicket(queue, id);
      return { id: ticket.id, title: ticket.title, status: ticket.status };
    })
  };
}
