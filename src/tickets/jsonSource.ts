import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { TicketBatchFileSchema } from './types.js';
import type { TicketInput, TicketSource } from './types.js';

export function createJsonSource(filePath: string, cwd?: string): TicketSource {
  const absolutePath = resolve(cwd ?? process.cwd(), filePath);

  return {
    name: `json:${absolutePath}`,

    async load(): Promise<TicketInput[]> {
      let raw: string;
      try {
        raw = await readFile(absolutePath, 'utf8');
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        throw new Error(`Failed to read ticket file "${absolutePath}": ${message}`);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(`Ticket file "${absolutePath}" is not valid JSON`);
      }

      const result = TicketBatchFileSchema.safeParse(parsed);
      if (!result.success) {
        const issues = result.error.issues
          .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
          .join('\n');
        throw new Error(
          `Ticket file "${absolutePath}" failed schema validation:\n${issues}`
        );
      }

      return result.data.tickets;
    }
  };
}
