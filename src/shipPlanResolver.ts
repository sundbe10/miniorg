import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { stdin as defaultInput, stdout as defaultOutput } from 'node:process';
import { createInterface } from 'node:readline/promises';

const MAX_SELECTION_ATTEMPTS = 3;

export type ResolveShipBriefPathOptions = {
  providedPath?: string;
  cwd?: string;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
};

function normalizeProvidedPath(providedPath: string | undefined): string | undefined {
  if (typeof providedPath !== 'string') {
    return undefined;
  }

  const trimmed = providedPath.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolvePlansDirectory(cwd: string): string {
  return resolve(cwd, '.miniorg', 'plans');
}

async function listJsonPlans(plansDirectory: string): Promise<string[]> {
  try {
    const entries = await readdir(plansDirectory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
  } catch {
    return [];
  }
}

function parseSelection(value: string, plans: string[]): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const selectedNumber = Number(trimmed);
  if (Number.isInteger(selectedNumber)) {
    const selectedByNumber = plans[selectedNumber - 1];
    if (selectedByNumber !== undefined) {
      return selectedByNumber;
    }
  }

  const selectedByName = plans.find((plan) => plan === trimmed);
  return selectedByName;
}

function renderPlanList(plans: string[]): string {
  const lines = ['[INPUT] Multiple JSON plan files found. Select one to ship:'];
  for (const [index, plan] of plans.entries()) {
    lines.push(`  ${index + 1}. ${plan}`);
  }
  return `${lines.join('\n')}\n`;
}

function parseNonInteractiveLines(rawInput: string): string[] {
  if (rawInput.length === 0) {
    return [];
  }

  const lines = rawInput.split(/\r?\n/u);
  const endsWithNewline = rawInput.endsWith('\n') || rawInput.endsWith('\r');
  return endsWithNewline ? lines.slice(0, -1) : lines;
}

async function readNonInteractiveSelections(input: NodeJS.ReadableStream): Promise<string[]> {
  let rawInput = '';
  for await (const chunk of input) {
    if (typeof chunk === 'string') {
      rawInput += chunk;
      continue;
    }

    rawInput += Buffer.from(chunk as Uint8Array).toString('utf8');
  }

  return parseNonInteractiveLines(rawInput);
}

export async function resolveShipBriefPath(
  options: ResolveShipBriefPathOptions = {}
): Promise<string> {
  const providedPath = normalizeProvidedPath(options.providedPath);
  if (providedPath !== undefined) {
    return providedPath;
  }

  const cwd = options.cwd ?? process.cwd();
  const output = options.output ?? defaultOutput;
  const input = options.input ?? defaultInput;
  const plansDirectory = resolvePlansDirectory(cwd);
  const plans = await listJsonPlans(plansDirectory);

  if (plans.length === 0) {
    throw new Error(
      'Cannot start work: no JSON plan files found in `.miniorg/plans`. Run `miniorg plan` first.'
    );
  }

  if (plans.length === 1) {
    const [plan] = plans;
    if (plan === undefined) {
      throw new Error('Cannot start work: failed to resolve the discovered plan file.');
    }

    output.write(`[INFO] Using discovered plan file ".miniorg/plans/${plan}".\n`);
    return resolve(plansDirectory, plan);
  }

  output.write(renderPlanList(plans));
  const isInteractiveInput = (input as { isTTY?: boolean }).isTTY === true;

  if (isInteractiveInput === false) {
    const selections = await readNonInteractiveSelections(input);
    for (let attempt = 1; attempt <= MAX_SELECTION_ATTEMPTS; attempt += 1) {
      const rawSelection = selections[attempt - 1] ?? '';
      const selectedPlan = parseSelection(rawSelection, plans);
      if (selectedPlan !== undefined) {
        return resolve(plansDirectory, selectedPlan);
      }

      output.write(`[WARN] Invalid selection "${rawSelection.trim()}".\n`);
    }

    throw new Error(
      'Cannot start work: no valid JSON plan selected. Re-run `miniorg ship .miniorg/plans/<plan>.json` or choose a valid option.'
    );
  }

  const readlineInterface = createInterface({
    input,
    output
  });

  try {
    for (let attempt = 1; attempt <= MAX_SELECTION_ATTEMPTS; attempt += 1) {
      const rawSelection = await readlineInterface.question(
        `Select plan (1-${plans.length} or exact filename): `
      );
      const selectedPlan = parseSelection(rawSelection, plans);
      if (selectedPlan !== undefined) {
        return resolve(plansDirectory, selectedPlan);
      }

      output.write(`[WARN] Invalid selection "${rawSelection.trim()}".\n`);
    }
  } finally {
    readlineInterface.close();
  }

  throw new Error(
    'Cannot start work: no valid JSON plan selected. Re-run `miniorg ship .miniorg/plans/<plan>.json` or choose a valid option.'
  );
}
