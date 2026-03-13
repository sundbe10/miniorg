import { z } from 'zod';

export type TicketStatus = 'queued' | 'in_progress' | 'done' | 'failed' | 'skipped';

export type TicketResult = {
  changedFiles: string[];
  summary: string;
  agentTurns: number;
  durationMs: number;
  error?: string;
};

export type Ticket = {
  id: string;
  title: string;
  description: string;
  acceptanceCriteria?: string[];
  dependsOn?: string[];
  priority?: number;
  status: TicketStatus;
  result?: TicketResult;
};

export const TicketInputSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  acceptanceCriteria: z.array(z.string().min(1)).optional(),
  dependsOn: z.array(z.string().min(1)).optional(),
  priority: z.number().int().min(0).optional()
});

export type TicketInput = z.infer<typeof TicketInputSchema>;

export const TicketBatchFileSchema = z.strictObject({
  tickets: z.array(TicketInputSchema).min(1)
});

export type TicketBatchFile = z.infer<typeof TicketBatchFileSchema>;

export type TicketSource = {
  readonly name: string;
  load(): Promise<TicketInput[]>;
};
