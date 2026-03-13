import type { TicketInput, TicketSource } from './types.js';

export function createCliSource(title: string): TicketSource {
  return {
    name: 'cli',

    async load(): Promise<TicketInput[]> {
      const trimmed = title.trim();
      if (trimmed.length === 0) {
        throw new Error('Ticket title must not be empty');
      }

      return [
        {
          id: 'CLI-001',
          title: trimmed,
          description: trimmed
        }
      ];
    }
  };
}
