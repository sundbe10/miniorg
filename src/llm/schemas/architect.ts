import { z } from 'zod';

const ArchitectComponentSchema = z.strictObject({
  name: z.string().min(1),
  responsibility: z.string().min(1),
  dependencies: z.array(z.string().min(1))
});

const ArchitectTaskSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  targetFiles: z.array(z.string().min(1)).min(1),
  dependsOn: z.array(z.string().min(1))
});

const ArchitectAdrSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  context: z.string().min(1),
  decision: z.string().min(1),
  consequences: z.array(z.string().min(1)).min(1)
});

export const ArchitectOutputSchema = z.strictObject({
  components: z.array(ArchitectComponentSchema).min(1),
  taskBreakdown: z.array(ArchitectTaskSchema).min(1),
  adrs: z.array(ArchitectAdrSchema).min(1),
  apiOrCliDesign: z.array(z.string().min(1)).min(1),
  recommendedSkills: z.array(z.string().min(1)).max(8).optional()
});

export type ArchitectOutput = z.infer<typeof ArchitectOutputSchema>;
