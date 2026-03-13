import { z } from 'zod';
import type { GenerateStructuredOutput, LlmClient } from './client.js';

type ValidationDiagnostic = {
  attempt: number;
  reason: string;
  rawOutput: string;
};

export type ValidationEvent =
  | {
      type: 'attempt_start';
      phase: string;
      schemaName: string;
      attempt: number;
      maxAttempts: number;
    }
  | {
      type: 'attempt_failed';
      phase: string;
      schemaName: string;
      attempt: number;
      maxAttempts: number;
      reason: string;
      rawOutput: string;
    }
  | {
      type: 'attempt_success';
      phase: string;
      schemaName: string;
      attempt: number;
      maxAttempts: number;
      rawOutput: string;
      retryCount: number;
    };

type GenerateValidatedOutputInput<TSchema extends z.ZodTypeAny> = {
  client: LlmClient;
  phase: string;
  schemaName: string;
  schema: TSchema;
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  maxRetries?: number;
  transientRetryBaseDelayMs?: number;
  transientRetryMaxDelayMs?: number;
  onValidationEvent?: (event: ValidationEvent) => void;
};

export type GenerateValidatedOutputResult<TSchema extends z.ZodTypeAny> = {
  validatedOutput: z.infer<TSchema>;
  retryCount: number;
  completion: GenerateStructuredOutput;
};

const DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_TRANSIENT_RETRY_MAX_DELAY_MS = 2000;
const RETRYABLE_HTTP_STATUS_CODES = new Set([408, 429]);
const RETRYABLE_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNABORTED',
  'UND_ERR_CONNECT_TIMEOUT'
]);
const RETRYABLE_ERROR_NAMES = new Set([
  'AbortError',
  'TimeoutError',
  'APIConnectionError',
  'APITimeoutError'
]);
type RetryableClassification = {
  retryable: boolean;
  reasons: string[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function readErrorCode(error: unknown): string | undefined {
  const record = asRecord(error);
  if (record === null) {
    return undefined;
  }

  return typeof record.code === 'string' ? record.code : undefined;
}

function readErrorStatus(error: unknown): number | undefined {
  const record = asRecord(error);
  if (record === null) {
    return undefined;
  }

  return typeof record.status === 'number' ? record.status : undefined;
}

function readErrorStringField(error: unknown, field: string): string | undefined {
  const record = asRecord(error);
  if (record === null) {
    return undefined;
  }

  const value = record[field];
  return typeof value === 'string' ? value : undefined;
}

function readNestedErrorStringField(error: unknown, field: string): string | undefined {
  const record = asRecord(error);
  if (record === null) {
    return undefined;
  }

  const nestedError = asRecord(record.error);
  if (nestedError === null) {
    return undefined;
  }

  const value = nestedError[field];
  return typeof value === 'string' ? value : undefined;
}

function readErrorName(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.name;
  }

  return readErrorStringField(error, 'name');
}

function readRequestId(error: unknown): string | undefined {
  const directRequestId = readErrorStringField(error, 'request_id');
  if (directRequestId !== undefined) {
    return directRequestId;
  }

  const headers = asRecord(asRecord(error)?.headers);
  if (headers === null) {
    return undefined;
  }

  const requestId = headers['x-request-id'];
  return typeof requestId === 'string' ? requestId : undefined;
}

function readEndpointHints(error: unknown): string[] {
  if (!(error instanceof Error)) {
    return [];
  }

  const matches = error.message.match(/\/v1\/[a-z0-9/_-]+/gi) ?? [];
  return [...new Set(matches.map((match) => match.toLowerCase()))];
}

function readLlmContextField(error: unknown, field: 'llm_endpoint' | 'llm_model' | 'llm_transport'): string | undefined {
  return readErrorStringField(error, field);
}

function sanitizeDelayMs(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }

  return Math.floor(value);
}

function calculateTransientBackoffMs(attemptIndex: number, baseDelayMs: number, maxDelayMs: number): number {
  if (attemptIndex < 0 || baseDelayMs === 0 || maxDelayMs === 0) {
    return 0;
  }

  const exponentialDelay = baseDelayMs * 2 ** attemptIndex;
  return Math.min(exponentialDelay, maxDelayMs);
}

function sleep(delayMs: number): Promise<void> {
  if (delayMs <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function classifyRetryableTransientError(error: unknown): RetryableClassification {
  const reasons: string[] = [];
  const status = readErrorStatus(error);
  if (status !== undefined && (status >= 500 || RETRYABLE_HTTP_STATUS_CODES.has(status))) {
    reasons.push(`http-status:${status}`);
  }

  const code = readErrorCode(error);
  if (code !== undefined && RETRYABLE_ERROR_CODES.has(code.toUpperCase())) {
    reasons.push(`error-code:${code.toUpperCase()}`);
  }

  const name = readErrorName(error);
  if (name !== undefined && RETRYABLE_ERROR_NAMES.has(name)) {
    reasons.push(`error-name:${name}`);
  }

  if (!(error instanceof Error)) {
    return {
      retryable: reasons.length > 0,
      reasons
    };
  }

  const normalizedMessage = error.message.toLowerCase();
  if (normalizedMessage.includes('timeout')) {
    reasons.push('message:timeout');
  }
  if (normalizedMessage.includes('temporarily unavailable')) {
    reasons.push('message:temporarily-unavailable');
  }
  if (normalizedMessage.includes('connection reset')) {
    reasons.push('message:connection-reset');
  }
  if (normalizedMessage.includes('network')) {
    reasons.push('message:network');
  }

  return {
    retryable: reasons.length > 0,
    reasons
  };
}

function formatTransientFailureReason(
  error: unknown,
  classification: RetryableClassification
): string {
  const message = error instanceof Error ? error.message : String(error);
  const details: string[] = [];
  const status = readErrorStatus(error);
  const code = readErrorCode(error);
  const name = readErrorName(error);
  const requestId = readRequestId(error);
  const endpoint = readLlmContextField(error, 'llm_endpoint');
  const model = readLlmContextField(error, 'llm_model');
  const transport = readLlmContextField(error, 'llm_transport');
  const type = readNestedErrorStringField(error, 'type');
  const param = readNestedErrorStringField(error, 'param');
  const providerMessage = readNestedErrorStringField(error, 'message');
  const endpointHints = readEndpointHints(error);

  if (name !== undefined) {
    details.push(`name=${name}`);
  }
  if (status !== undefined) {
    details.push(`status=${status}`);
  }
  if (code !== undefined) {
    details.push(`code=${code}`);
  }
  if (type !== undefined) {
    details.push(`type=${type}`);
  }
  if (param !== undefined) {
    details.push(`param=${param}`);
  }
  if (requestId !== undefined) {
    details.push(`request_id=${requestId}`);
  }
  if (endpoint !== undefined) {
    details.push(`llm_endpoint=${endpoint}`);
  }
  if (model !== undefined) {
    details.push(`llm_model=${model}`);
  }
  if (transport !== undefined) {
    details.push(`llm_transport=${transport}`);
  }
  if (endpointHints.length > 0) {
    details.push(`endpoint_hints=${endpointHints.join('|')}`);
  }
  if (providerMessage !== undefined && providerMessage !== message) {
    details.push(`provider_message=${providerMessage}`);
  }
  details.push(`retry_classification=${classification.reasons.join('|')}`);

  return `Transient generation failure (classified retryable): ${message} (${details.join(', ')})`;
}

function formatZodIssuePath(path: PropertyKey[]): string {
  if (path.length === 0) {
    return '<root>';
  }

  return path.map((segment) => String(segment)).join('.');
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${formatZodIssuePath(issue.path)}: ${issue.message}`).join('; ');
}

function getAttemptMessage(diagnostic: ValidationDiagnostic): string {
  return `Attempt ${diagnostic.attempt}: ${diagnostic.reason}`;
}

export class StructuredOutputValidationError extends Error {
  readonly phase: string;
  readonly schemaName: string;
  readonly diagnostics: ValidationDiagnostic[];

  constructor(phase: string, schemaName: string, diagnostics: ValidationDiagnostic[]) {
    const details = diagnostics.map(getAttemptMessage).join(' | ');
    super(
      `${phase} output failed validation for schema "${schemaName}" after ${diagnostics.length} attempts. ${details}`
    );
    this.name = 'StructuredOutputValidationError';
    this.phase = phase;
    this.schemaName = schemaName;
    this.diagnostics = diagnostics;
  }
}

export async function generateValidatedOutput<TSchema extends z.ZodTypeAny>(
  input: GenerateValidatedOutputInput<TSchema>
): Promise<GenerateValidatedOutputResult<TSchema>> {
  const maxRetries = input.maxRetries ?? 2;
  const retryBaseDelayMs = sanitizeDelayMs(
    input.transientRetryBaseDelayMs,
    DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS
  );
  const retryMaxDelayMs = sanitizeDelayMs(
    input.transientRetryMaxDelayMs,
    DEFAULT_TRANSIENT_RETRY_MAX_DELAY_MS
  );
  const maxAttempts = maxRetries + 1;
  const diagnostics: ValidationDiagnostic[] = [];
  let retryUserPrompt = input.userPrompt;

  for (let attemptIndex = 0; attemptIndex <= maxRetries; attemptIndex += 1) {
    const attempt = attemptIndex + 1;
    input.onValidationEvent?.({
      type: 'attempt_start',
      phase: input.phase,
      schemaName: input.schemaName,
      attempt,
      maxAttempts
    });

    let completion: GenerateStructuredOutput;
    try {
      completion = await input.client.generateStructured({
        systemPrompt: input.systemPrompt,
        userPrompt: retryUserPrompt,
        ...(input.model !== undefined ? { model: input.model } : {})
      });
    } catch (error) {
      const classification = classifyRetryableTransientError(error);
      if (!classification.retryable) {
        throw error;
      }

      const backoffMs = calculateTransientBackoffMs(attemptIndex, retryBaseDelayMs, retryMaxDelayMs);
      const failureReason =
        attemptIndex < maxRetries
          ? `${formatTransientFailureReason(error, classification)} (retrying in ${backoffMs}ms)`
          : formatTransientFailureReason(error, classification);

      diagnostics.push({
        attempt,
        reason: failureReason,
        rawOutput: ''
      });
      input.onValidationEvent?.({
        type: 'attempt_failed',
        phase: input.phase,
        schemaName: input.schemaName,
        attempt,
        maxAttempts,
        reason: failureReason,
        rawOutput: ''
      });

      if (attemptIndex === maxRetries) {
        break;
      }

      await sleep(backoffMs);
      continue;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(completion.rawOutput);
    } catch (error) {
      const diagnosticsText =
        error instanceof Error ? `Invalid JSON: ${error.message}` : 'Invalid JSON: unknown parse error';
      diagnostics.push({
        attempt,
        reason: diagnosticsText,
        rawOutput: completion.rawOutput
      });
      input.onValidationEvent?.({
        type: 'attempt_failed',
        phase: input.phase,
        schemaName: input.schemaName,
        attempt,
        maxAttempts,
        reason: diagnosticsText,
        rawOutput: completion.rawOutput
      });
      if (attemptIndex === maxRetries) {
        break;
      }
      retryUserPrompt = [
        input.userPrompt,
        '',
        'Previous attempt failed JSON parsing.',
        diagnosticsText,
        'Return corrected JSON only and match the requested schema exactly.'
      ].join('\n');
      continue;
    }

    const parsed = input.schema.safeParse(parsedJson);
    if (parsed.success) {
      input.onValidationEvent?.({
        type: 'attempt_success',
        phase: input.phase,
        schemaName: input.schemaName,
        attempt,
        maxAttempts,
        rawOutput: completion.rawOutput,
        retryCount: attemptIndex
      });
      return {
        validatedOutput: parsed.data,
        retryCount: attemptIndex,
        completion
      };
    }

    const diagnosticsText = `Schema mismatch: ${formatZodIssues(parsed.error)}`;
    diagnostics.push({
      attempt,
      reason: diagnosticsText,
      rawOutput: completion.rawOutput
    });
    input.onValidationEvent?.({
      type: 'attempt_failed',
      phase: input.phase,
      schemaName: input.schemaName,
      attempt,
      maxAttempts,
      reason: diagnosticsText,
      rawOutput: completion.rawOutput
    });
    if (attemptIndex === maxRetries) {
      break;
    }
    retryUserPrompt = [
      input.userPrompt,
      '',
      'Previous attempt failed schema validation.',
      diagnosticsText,
      'Return corrected JSON only and match the requested schema exactly.'
    ].join('\n');
  }

  throw new StructuredOutputValidationError(input.phase, input.schemaName, diagnostics);
}
