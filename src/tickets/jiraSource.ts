import type { TicketInput, TicketSource } from './types.js';

export function createJiraSource(_query: string): TicketSource {
  return {
    name: 'jira',

    async load(): Promise<TicketInput[]> {
      throw new Error(
        'Jira ticket source is not yet implemented. ' +
          'Use a JSON file or CLI --ticket flag instead.'
      );
    }
  };
}
