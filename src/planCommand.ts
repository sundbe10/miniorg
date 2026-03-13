import { access, mkdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { stdin as defaultInput, stdout as defaultOutput } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { z } from 'zod';
import type { LlmClient } from './llm/client.js';
import { createClaudeLlmClient } from './llm/claudeClient.js';
import { loadPmSystemPrompt } from './llm/prompts/index.js';
import { PmOutputSchema } from './llm/schemas/index.js';
import {
  StructuredOutputValidationError,
  generateValidatedOutput,
  type ValidationEvent
} from './llm/structuredValidation.js';

export type RunPlanCommandOptions = {
  idea?: string;
  outputPath?: string;
  overwrite?: boolean;
  verbose?: boolean;
  questions?: boolean;
  cwd?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
};

export type RunPlanCommandDependencies = {
  llmClient?: LlmClient;
};

export type PlanCommandResult = {
  outputPath: string;
  objective: string;
};

const PLAN_DISCOVERY_MAX_ROUNDS = 2;

const PlanDiscoveryQuestionSchema = z.strictObject({
  id: z.string().min(1),
  question: z.string().min(1)
});

const PlanDiscoveryOutputSchema = z
  .strictObject({
    needsClarification: z.boolean(),
    summary: z.string().min(1),
    projectName: z.string().min(1),
    questions: z.array(PlanDiscoveryQuestionSchema).max(3),
    assumptions: z.array(z.string().min(1))
  })
  .superRefine((value, context) => {
    if (value.needsClarification && value.questions.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['questions'],
        message:
          'questions must include at least one follow-up question when needsClarification=true.'
      });
    }
  });

type PlanDiscoveryOutput = z.infer<typeof PlanDiscoveryOutputSchema>;
type ClarificationAnswer = {
  id: string;
  question: string;
  answer: string;
};

const PLAN_DISCOVERY_SYSTEM_PROMPT = [
  'You are the product discovery agent for MiniOrg.',
  'Your job is to decide if follow-up questions are required before PM planning.',
  'Return JSON only.',
  '',
  'Output schema:',
  '- needsClarification: boolean',
  '- summary: string (concise current understanding of what will be built)',
  '- projectName: string (short kebab-case project slug, 6 words max, e.g. "local-todo-cli" or "podcast-lore-extractor")',
  '- questions: array of at most 3 objects with {id, question}',
  '- assumptions: array of strings',
  '',
  'Rules:',
  '- Ask questions only when the answer can change MVP scope, architecture direction, or acceptance criteria.',
  '- If enough detail is present, set needsClarification=false and return an empty questions array.',
  '- Keep questions concrete and answerable in one sentence.',
  '- If needsClarification=true, include at least one question.',
  '- Use assumptions for reasonable defaults when clarification is not strictly required.'
].join('\n');

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function formatTimestamp(now: Date): string {
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '_',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds())
  ].join('');
}

function slugifyIdea(idea: string): string {
  const slug = idea
    .toLowerCase()
    .replace(/[`*_~#]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');

  return slug.length > 0 ? slug : 'plan';
}

function resolveDefaultPlanOutputPath(cwd: string, idea: string, now: Date = new Date()): string {
  const slug = slugifyIdea(idea);
  const timestamp = formatTimestamp(now);
  return resolve(cwd, '.miniorg', 'plans', `${slug}-${timestamp}.json`);
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function createPreview(value: string, maxLength = 800): string {
  if (value.length <= maxLength) {
    return value;
  }

  const truncated = value.length - maxLength;
  return `${value.slice(0, maxLength)}\n... [truncated ${truncated} chars]`;
}

function logVerbose(
  output: NodeJS.WritableStream,
  enabled: boolean,
  message: string
): void {
  if (!enabled) {
    return;
  }

  output.write(`[VERBOSE][PLAN] ${message}\n`);
}

function logValidationEvent(
  output: NodeJS.WritableStream,
  enabled: boolean,
  event: ValidationEvent
): void {
  if (!enabled) {
    return;
  }

  if (event.type === 'attempt_start') {
    logVerbose(
      output,
      enabled,
      `Attempt ${event.attempt}/${event.maxAttempts} started (${event.schemaName})`
    );
    return;
  }

  if (event.type === 'attempt_failed') {
    logVerbose(
      output,
      enabled,
      `Attempt ${event.attempt}/${event.maxAttempts} failed: ${event.reason}`
    );
    logVerbose(output, enabled, `Attempt ${event.attempt} raw output:\n${createPreview(event.rawOutput)}`);
    return;
  }

  logVerbose(
    output,
    enabled,
    `Attempt ${event.attempt}/${event.maxAttempts} succeeded (retries=${event.retryCount})`
  );
  logVerbose(output, enabled, `Attempt ${event.attempt} raw output:\n${createPreview(event.rawOutput)}`);
}

function normalizeNonEmptyValue(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

async function readNonInteractiveInput(input: NodeJS.ReadableStream): Promise<string> {
  let value = '';
  for await (const chunk of input) {
    if (typeof chunk === 'string') {
      value += chunk;
      continue;
    }

    value += Buffer.from(chunk as Uint8Array).toString('utf8');
  }

  return value.trim();
}

async function resolveIdea(
  providedIdea: string | undefined,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Promise<string> {
  const explicitIdea = normalizeNonEmptyValue(providedIdea);
  if (explicitIdea !== undefined) {
    return explicitIdea;
  }

  const isInteractive = (input as { isTTY?: boolean }).isTTY === true;
  if (isInteractive) {
    const readlineInterface = createInterface({
      input,
      output
    });

    try {
      const response = await readlineInterface.question('What do you want to build? ');
      const interactiveIdea = normalizeNonEmptyValue(response);
      if (interactiveIdea !== undefined) {
        return interactiveIdea;
      }
    } finally {
      readlineInterface.close();
    }
  } else {
    const pipedIdea = normalizeNonEmptyValue(await readNonInteractiveInput(input));
    if (pipedIdea !== undefined) {
      return pipedIdea;
    }
  }

  throw new Error(
    'Plan input is empty. Provide an idea argument, type it interactively, or pipe it over stdin.'
  );
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function createDiscoveryPrompt(idea: string, answers: ClarificationAnswer[]): string {
  const sections = [
    '# Product Idea',
    idea,
    '',
    'Decide whether follow-up questions are required before generating a PM plan.',
    'Ask questions only for missing decisions that could materially change scope or acceptance criteria.',
    'If the idea is already specific enough for an MVP plan, set needsClarification=false and return no questions.',
    '',
    'Question guidelines:',
    '- Ask at most 3 concise questions.',
    '- Focus on MVP boundary, primary output, and success definition.',
    '- Do not ask implementation trivia.'
  ];

  if (answers.length > 0) {
    sections.push('', 'Clarification answers so far:');
    for (const answer of answers) {
      sections.push(`- (${answer.id}) Q: ${answer.question}`);
      sections.push(`  A: ${answer.answer}`);
    }
  }

  return sections.join('\n');
}

function createPmPrompt(
  idea: string,
  discovery: PlanDiscoveryOutput,
  answers: ClarificationAnswer[]
): string {
  const lines = [
    '# Product Idea',
    idea,
    '',
    '# Discovery Summary',
    discovery.summary
  ];

  if (answers.length > 0) {
    lines.push('', '# Clarifications');
    for (const answer of answers) {
      lines.push(`- (${answer.id}) Q: ${answer.question}`);
      lines.push(`  A: ${answer.answer}`);
    }
  }

  if (discovery.assumptions.length > 0) {
    lines.push('', '# Working Assumptions');
    for (const assumption of discovery.assumptions) {
      lines.push(`- ${assumption}`);
    }
  }

  lines.push(
    '',
    'Convert this into executable PM output for MiniOrg.',
    'Infer practical MVP scope, risks, and constraints from the idea if missing.',
    '',
    'Acceptance criteria guidelines:',
    '- Favor directly testable outcomes via command output, API response, file/database state, or automated test evidence.',
    '- Include concrete signals when possible (for example: exit code, HTTP status, file path, field name, count, threshold, pass/fail behavior).',
    '- Avoid purely vague quality wording such as "improve", "optimize", "seamless", "robust", or "better" unless paired with observable behavior.',
    '- A good default shape is: "When <action>, the system <observable result>".',
    '',
    'Examples of acceptable criteria:',
    '- `pnpm ingest sample.mp3` exits with code 0 and writes `data/transcripts/sample.json`.',
    '- `POST /events` returns HTTP 202 with a JSON body containing `jobId`.',
    '- `entities.json` contains at least 20 records with `name` and `type` fields.',
    '',
    'Plan composition guidance:',
    '- Group related stories into epics by functional area or implementation phase.',
    '- Use epic-level dependsOn for coarse ordering between groups.',
    '- Use story-level dependsOn for fine-grained ordering within an epic.',
    '- Each story should be implementable in a single focused agent session.',
    '- Split large features into multiple stories rather than creating broad ones.',
    '- Each story should have 1-3 concrete acceptance criteria.'
  );

  return lines.join('\n');
}

async function askDiscoveryQuestions(
  questions: PlanDiscoveryOutput['questions'],
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream
): Promise<ClarificationAnswer[]> {
  const readlineInterface = createInterface({
    input,
    output
  });

  const answers: ClarificationAnswer[] = [];
  try {
    for (const [index, question] of questions.entries()) {
      let answer = '';
      while (answer.length === 0) {
        const response = await readlineInterface.question(
          `[PLAN] Clarification ${index + 1}/${questions.length}: ${question.question}\n> `
        );
        answer = response.trim();
      }

      answers.push({
        id: question.id,
        question: question.question,
        answer
      });
    }
  } finally {
    readlineInterface.close();
  }

  return answers;
}

function createClarificationRequiredMessage(questions: PlanDiscoveryOutput['questions']): string {
  const lines = [
    'Plan discovery needs clarification before generating a valid plan.',
    'Re-run interactively and answer these questions (or provide more detail in the initial idea):'
  ];
  for (const question of questions) {
    lines.push(`- ${question.question}`);
  }

  return lines.join('\n');
}

export async function runPlanCommand(
  options: RunPlanCommandOptions = {},
  dependencies: RunPlanCommandDependencies = {}
): Promise<PlanCommandResult> {
  const cwd = options.cwd ?? process.cwd();
  const input = options.input ?? defaultInput;
  const output = options.output ?? defaultOutput;
  const overwrite = options.overwrite ?? false;
  const verbose = options.verbose ?? false;
  const questionsEnabled = options.questions ?? true;
  const idea = await resolveIdea(options.idea, input, output);
  const explicitOutputPath =
    options.outputPath !== undefined ? resolve(cwd, options.outputPath) : undefined;

  if (explicitOutputPath !== undefined && !overwrite && (await fileExists(explicitOutputPath))) {
    throw new Error(
      `Output file already exists: ${explicitOutputPath}. Use --overwrite or provide --output <path>.`
    );
  }

  output.write('[PHASE] PLAN start\n');

  const llmClient = dependencies.llmClient ?? createClaudeLlmClient();
  const isInteractiveInput = (input as { isTTY?: boolean }).isTTY === true;
  const discoveryAnswers: ClarificationAnswer[] = [];
  let discoveryOutput: PlanDiscoveryOutput | null = null;

  for (let round = 1; round <= PLAN_DISCOVERY_MAX_ROUNDS; round += 1) {
    const discoveryPrompt = createDiscoveryPrompt(idea, discoveryAnswers);
    logVerbose(
      output,
      verbose,
      `Request schema=plan-discovery-output promptChars=${discoveryPrompt.length}`
    );
    logVerbose(output, verbose, `Plan discovery prompt preview:\n${createPreview(discoveryPrompt)}`);

    const generatedDiscovery = await generateValidatedOutput({
      client: llmClient,
      phase: 'PLAN_DISCOVERY',
      schemaName: 'plan-discovery-output',
      schema: PlanDiscoveryOutputSchema,
      systemPrompt: PLAN_DISCOVERY_SYSTEM_PROMPT,
      userPrompt: discoveryPrompt,
      onValidationEvent: (event) => logValidationEvent(output, verbose, event)
    });

    discoveryOutput = generatedDiscovery.validatedOutput;
    logVerbose(
      output,
      verbose,
      `Discovery round ${round} summary: ${collapseWhitespace(discoveryOutput.summary)}`
    );

    if (!discoveryOutput.needsClarification || discoveryOutput.questions.length === 0) {
      break;
    }

    if (!questionsEnabled || !isInteractiveInput) {
      throw new Error(createClarificationRequiredMessage(discoveryOutput.questions));
    }

    if (round === PLAN_DISCOVERY_MAX_ROUNDS) {
      throw new Error(
        `Plan discovery still requires clarification after ${PLAN_DISCOVERY_MAX_ROUNDS} rounds. ${createClarificationRequiredMessage(
          discoveryOutput.questions
        )}`
      );
    }

    const roundAnswers = await askDiscoveryQuestions(discoveryOutput.questions, input, output);
    discoveryAnswers.push(...roundAnswers);
  }

  if (discoveryOutput === null) {
    throw new Error('Plan discovery failed to produce a usable output.');
  }

  const outputPath =
    explicitOutputPath ?? resolveDefaultPlanOutputPath(cwd, discoveryOutput.projectName);

  const pmSystemPrompt = await loadPmSystemPrompt();
  const userPrompt = createPmPrompt(idea, discoveryOutput, discoveryAnswers);
  logVerbose(
    output,
    verbose,
    `Request schema=pm-output promptChars=${userPrompt.length}`
  );
  logVerbose(output, verbose, `Prompt preview:\n${createPreview(userPrompt)}`);
  const generated = await generateValidatedOutput({
    client: llmClient,
    phase: 'PM',
    schemaName: 'pm-output',
    schema: PmOutputSchema,
    systemPrompt: pmSystemPrompt,
    userPrompt,
    maxRetries: 5,
    onValidationEvent: (event) => logValidationEvent(output, verbose, event)
  });
  logVerbose(
    output,
    verbose,
    `Validated objective: ${collapseWhitespace(generated.validatedOutput.objective)}`
  );

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${JSON.stringify(generated.validatedOutput, null, 2)}\n`,
    'utf8'
  );

  output.write(
    `[PLAN] model=${generated.completion.model} usage.input=${generated.completion.usage.inputTokens ?? 'n/a'} usage.output=${generated.completion.usage.outputTokens ?? 'n/a'} usage.total=${generated.completion.usage.totalTokens ?? 'n/a'} retries=${generated.retryCount}\n`
  );
  output.write(`[SUMMARY] PASS Plan saved to ${outputPath}\n`);

  return {
    outputPath,
    objective: generated.validatedOutput.objective
  };
}

export { StructuredOutputValidationError };
