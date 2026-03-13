import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runPlanCommand } from '../src/planCommand.js';
import type { LlmClient } from '../src/llm/client.js';

const VALID_PM_OUTPUT = {
  objective: 'Build a local todo CLI',
  scope: ['Support add/list/complete commands with local persistence'],
  epics: [
    {
      id: 'EP-1',
      title: 'Core CLI commands',
      dependsOn: [],
      stories: [
        {
          id: 'US-1',
          title: 'Create todo from CLI',
          dependsOn: [],
          acceptanceCriteria: [
            'Running `todo add "Buy milk"` exits with code 0 and appends one item to `data/todos.json`.'
          ]
        }
      ]
    }
  ],
  risks: ['Ambiguous CLI argument parsing can cause command failures.'],
  constraints: ['Keep execution local and deterministic with test coverage.']
} as const;

const VALID_DISCOVERY_OUTPUT = {
  needsClarification: false,
  summary: 'Build a local todo CLI MVP with deterministic command behavior.',
  projectName: 'local-todo-cli',
  questions: [],
  assumptions: ['CLI is local-only and persists data in a workspace JSON file.']
} as const;

function createWritableBuffer(): { output: Writable; read: () => string } {
  let data = '';
  return {
    output: new Writable({
      write(chunk, _encoding, callback) {
        data += String(chunk);
        callback();
      }
    }),
    read: () => data
  };
}

function createMockLlmSequence(rawOutputs: string[]): {
  llmClient: LlmClient;
  generateStructuredMock: ReturnType<typeof vi.fn>;
} {
  const queue = [...rawOutputs];
  const generateStructuredMock = vi.fn(async (input: { model?: string }) => {
    const nextRawOutput = queue.shift();
    if (nextRawOutput === undefined) {
      throw new Error('Mock LLM exhausted outputs.');
    }

    return {
      provider: 'claude-cli' as const,
      model: input.model ?? 'test-model',
      rawOutput: nextRawOutput,
      usage: {
        inputTokens: 10,
        outputTokens: 12,
        totalTokens: 22
      }
    };
  });

  return {
    llmClient: {
      generateStructured: generateStructuredMock
    },
    generateStructuredMock
  };
}

function createMockPlanLlm(): LlmClient {
  return createMockLlmSequence([
    JSON.stringify(VALID_DISCOVERY_OUTPUT),
    JSON.stringify(VALID_PM_OUTPUT)
  ]).llmClient;
}

describe('runPlanCommand', () => {
  let tempDirectory = '';

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), 'miniorg-plan-command-'));
  });

  afterEach(async () => {
    await rm(tempDirectory, { recursive: true, force: true });
  });

  it('writes plan JSON from explicit idea input', async () => {
    const outputPath = 'campaign.plan.json';
    const { output, read } = createWritableBuffer();
    const llmClient = createMockPlanLlm();

    const result = await runPlanCommand(
      {
        idea: 'Build a local todo CLI for campaign notes',
        outputPath,
        cwd: tempDirectory,
        output,
        verbose: true
      },
      { llmClient }
    );

    expect(result.outputPath).toBe(resolve(tempDirectory, outputPath));
    expect(read()).toContain('[PHASE] PLAN start');
    expect(read()).toContain('[VERBOSE][PLAN] Request schema=plan-discovery-output');
    expect(read()).toContain('[VERBOSE][PLAN] Request schema=pm-output');
    expect(read()).toContain('[VERBOSE][PLAN] Attempt 1/3 started (plan-discovery-output)');
    expect(read()).toContain('[VERBOSE][PLAN] Attempt 1/6 started (pm-output)');
    expect(read()).toContain('[SUMMARY] PASS Plan saved to');

    const persisted = JSON.parse(
      await readFile(resolve(tempDirectory, outputPath), 'utf8')
    ) as unknown;
    expect(persisted).toEqual(VALID_PM_OUTPUT);
  });

  it('accepts non-interactive stdin as idea input', async () => {
    const outputPath = 'stdin.plan.json';
    const llmClient = createMockPlanLlm();

    const result = await runPlanCommand(
      {
        outputPath,
        cwd: tempDirectory,
        input: Readable.from(['Build a campaign assistant from podcast audio\n'])
      },
      { llmClient }
    );

    expect(result.outputPath).toBe(resolve(tempDirectory, outputPath));
  });

  it('writes default output under .miniorg/plans with task slug and timestamp', async () => {
    const llmClient = createMockPlanLlm();

    const result = await runPlanCommand(
      {
        idea: 'Build an audio lore extractor for dnd podcasts',
        cwd: tempDirectory
      },
      { llmClient }
    );

    expect(result.outputPath).toContain('/.miniorg/plans/');
    expect(result.outputPath).toMatch(
      /local-todo-cli-\d{8}_\d{6}\.json$/
    );

    const generatedFiles = await readdir(resolve(tempDirectory, '.miniorg', 'plans'));
    expect(generatedFiles).toHaveLength(1);
  });

  it('fails when output file already exists without overwrite', async () => {
    const outputPath = resolve(tempDirectory, 'plan.json');
    await writeFile(outputPath, '{}\n', 'utf8');
    const llmClient = createMockPlanLlm();

    await expect(
      runPlanCommand(
        {
          idea: 'Build a planning command',
          outputPath: 'plan.json',
          cwd: tempDirectory
        },
        { llmClient }
      )
    ).rejects.toThrow('Output file already exists');
  });

  it('overwrites output file when overwrite=true', async () => {
    const outputPath = resolve(tempDirectory, 'plan.json');
    await writeFile(outputPath, '{"old":true}\n', 'utf8');
    const llmClient = createMockPlanLlm();

    await runPlanCommand(
      {
        idea: 'Build a planning command',
        outputPath: 'plan.json',
        cwd: tempDirectory,
        overwrite: true
      },
      { llmClient }
    );

    const persisted = JSON.parse(await readFile(outputPath, 'utf8')) as unknown;
    expect(persisted).toEqual(VALID_PM_OUTPUT);
  });

  it('fails when no idea is provided and stdin is empty', async () => {
    const llmClient = createMockPlanLlm();

    await expect(
      runPlanCommand(
        {
          cwd: tempDirectory,
          input: Readable.from([''])
        },
        { llmClient }
      )
    ).rejects.toThrow('Plan input is empty');
  });

  it('retries PM generation when initial output fails schema validation', async () => {
    const invalidPmOutput = {
      ...VALID_PM_OUTPUT,
      epics: [
        {
          id: 'EP-1',
          title: 'Core CLI commands',
          dependsOn: [],
          stories: [
            {
              id: 'US-1',
              title: 'Create todo from CLI',
              dependsOn: [],
              acceptanceCriteria: ['Improve user experience']
            }
          ]
        }
      ]
    };
    const { llmClient, generateStructuredMock } = createMockLlmSequence([
      JSON.stringify(VALID_DISCOVERY_OUTPUT),
      JSON.stringify(invalidPmOutput),
      JSON.stringify(VALID_PM_OUTPUT)
    ]);

    const result = await runPlanCommand(
      {
        idea: 'Build a local todo CLI',
        outputPath: 'plan.json',
        cwd: tempDirectory
      },
      { llmClient }
    );

    expect(result.outputPath).toBe(resolve(tempDirectory, 'plan.json'));
    expect(result.objective).toBe(VALID_PM_OUTPUT.objective);
    expect(generateStructuredMock).toHaveBeenCalledTimes(3);
  });

  it('fails in non-interactive mode when discovery requires clarification', async () => {
    const discoveryNeedsQuestions = {
      needsClarification: true,
      summary: 'Need clarification to avoid generating the wrong MVP.',
      projectName: 'ai-campaign-world',
      questions: [
        {
          id: 'Q1',
          question: 'Should the first release process all 80 hours or only a pilot subset?'
        }
      ],
      assumptions: []
    };
    const { llmClient } = createMockLlmSequence([JSON.stringify(discoveryNeedsQuestions)]);

    await expect(
      runPlanCommand(
        {
          idea: 'Transform 80 hours of podcast audio into an AI campaign world',
          cwd: tempDirectory,
          questions: true
        },
        { llmClient }
      )
    ).rejects.toThrow('Plan discovery needs clarification before generating a valid plan.');
  });
});
