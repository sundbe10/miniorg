import { z } from 'zod';

const OptionalListPathSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'string') {
      return value;
    }

    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  },
  z.string().min(1).optional()
);

const EngineerListActionSchema = z.strictObject({
  type: z.literal('list'),
  path: OptionalListPathSchema
});

const EngineerReadActionSchema = z.strictObject({
  type: z.literal('read'),
  path: z.string().trim().min(1)
});

const EngineerWriteActionSchema = z.strictObject({
  type: z.literal('write'),
  path: z.string().trim().min(1),
  content: z.string()
});

const EngineerCommandActionSchema = z.strictObject({
  type: z.literal('command'),
  command: z.string().trim().min(1)
});

export const EngineerActionSchema = z.discriminatedUnion('type', [
  EngineerListActionSchema,
  EngineerReadActionSchema,
  EngineerWriteActionSchema,
  EngineerCommandActionSchema
]);

const EngineerTaskExecutionSchema = z.strictObject({
  taskId: z.string().trim().min(1),
  actions: z.array(EngineerActionSchema).min(1)
});

export const EngineerOutputSchema = z.strictObject({
  summary: z.string().trim().min(1),
  tasks: z.array(EngineerTaskExecutionSchema).min(1)
});

export type EngineerAction = z.infer<typeof EngineerActionSchema>;
export type EngineerOutput = z.infer<typeof EngineerOutputSchema>;
