import { readFile, readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { PmOutputSchema } from '../llm/schemas/pm.js';
import type { PmOutput } from '../llm/schemas/pm.js';
import type { TicketInput, TicketSource } from './types.js';

const PLANS_DIRECTORY = join('.miniorg', 'plans');

export async function discoverPlanFiles(cwd: string): Promise<string[]> {
  const plansDir = resolve(cwd, PLANS_DIRECTORY);

  let entries: string[];
  try {
    entries = await readdir(plansDir);
  } catch {
    return [];
  }

  const jsonFiles = entries
    .filter((entry) => entry.endsWith('.json'))
    .sort()
    .reverse();

  return jsonFiles.map((file) => join(plansDir, file));
}

function flattenEpicsToTickets(plan: PmOutput): TicketInput[] {
  const epicStoryIds = new Map<string, string[]>();
  for (const epic of plan.epics) {
    epicStoryIds.set(
      epic.id,
      epic.stories.map((s) => s.id)
    );
  }

  const tickets: TicketInput[] = [];

  for (const epic of plan.epics) {
    const upstreamStoryIds: string[] = [];
    for (const depEpicId of epic.dependsOn) {
      const ids = epicStoryIds.get(depEpicId);
      if (ids !== undefined) {
        upstreamStoryIds.push(...ids);
      }
    }

    for (const story of epic.stories) {
      const combined = [...new Set([...upstreamStoryIds, ...story.dependsOn])];
      tickets.push({
        id: story.id,
        title: story.title,
        description: story.acceptanceCriteria.join('\n'),
        acceptanceCriteria: story.acceptanceCriteria,
        dependsOn: combined
      });
    }
  }

  return tickets;
}

export function createPlanSource(filePath: string, cwd?: string): TicketSource {
  const absolutePath = resolve(cwd ?? process.cwd(), filePath);

  return {
    name: `plan:${absolutePath}`,

    async load(): Promise<TicketInput[]> {
      let raw: string;
      try {
        raw = await readFile(absolutePath, 'utf8');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to read plan file "${absolutePath}": ${message}`);
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error(`Plan file "${absolutePath}" is not valid JSON`);
      }

      const result = PmOutputSchema.safeParse(parsed);
      if (!result.success) {
        const issues = result.error.issues
          .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
          .join('\n');
        throw new Error(
          `Plan file "${absolutePath}" failed schema validation:\n${issues}`
        );
      }

      return flattenEpicsToTickets(result.data);
    }
  };
}

export function formatPlanFileChoice(filePath: string): string {
  return basename(filePath);
}
