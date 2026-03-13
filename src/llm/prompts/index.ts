import { readFile } from 'node:fs/promises';

function getPromptPaths(fileName: string): URL[] {
  return [
    new URL(`./${fileName}`, import.meta.url),
    new URL(`../../../src/llm/prompts/${fileName}`, import.meta.url)
  ];
}

async function loadSystemPrompt(fileName: string, phase: string): Promise<string> {
  for (const promptPath of getPromptPaths(fileName)) {
    try {
      const prompt = await readFile(promptPath, 'utf8');
      if (prompt.trim().length > 0) {
        return prompt;
      }
    } catch {
      continue;
    }
  }

  throw new Error(`${phase} prompt template not found: expected src/llm/prompts/${fileName}`);
}

export async function loadPmSystemPrompt(): Promise<string> {
  return loadSystemPrompt('pm.md', 'PM');
}

export async function loadArchitectSystemPrompt(): Promise<string> {
  return loadSystemPrompt('architect.md', 'ARCHITECT');
}

export async function loadEngineerSystemPrompt(): Promise<string> {
  return loadSystemPrompt('engineer.md', 'ENGINEER');
}
