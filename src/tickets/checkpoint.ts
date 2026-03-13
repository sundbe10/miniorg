import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TicketQueue } from './queue.js';

function checkpointDir(basePath?: string): string {
  return resolve(basePath ?? process.cwd(), '.miniorg', 'checkpoints');
}

function checkpointFilePath(batchId: string, basePath?: string): string {
  return join(checkpointDir(basePath), `${batchId}.json`);
}

export async function saveCheckpoint(
  queue: TicketQueue,
  basePath?: string
): Promise<string> {
  const dir = checkpointDir(basePath);
  await mkdir(dir, { recursive: true });

  const filePath = checkpointFilePath(queue.batchId, basePath);
  const data = {
    ...queue,
    checkpointedAt: new Date().toISOString()
  };

  await writeFile(filePath, JSON.stringify(data, null, 2).concat('\n'), 'utf8');
  return filePath;
}

export async function loadCheckpoint(
  batchId: string,
  basePath?: string
): Promise<TicketQueue> {
  const filePath = checkpointFilePath(batchId, basePath);

  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    throw new Error(`Failed to read checkpoint "${filePath}": ${message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Checkpoint "${filePath}" is not valid JSON`);
  }

  const data = parsed as Record<string, unknown>;
  if (
    typeof data['batchId'] !== 'string' ||
    !Array.isArray(data['tickets']) ||
    !Array.isArray(data['order'])
  ) {
    throw new Error(`Checkpoint "${filePath}" has invalid structure`);
  }

  return {
    batchId: data['batchId'],
    tickets: data['tickets'] as TicketQueue['tickets'],
    order: data['order'] as string[],
    createdAt:
      typeof data['createdAt'] === 'string'
        ? data['createdAt']
        : new Date().toISOString(),
    updatedAt:
      typeof data['updatedAt'] === 'string'
        ? data['updatedAt']
        : new Date().toISOString()
  };
}

export async function findLatestCheckpoint(
  basePath?: string
): Promise<string | undefined> {
  const dir = checkpointDir(basePath);

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return undefined;
  }

  const checkpoints = entries
    .filter((e) => e.endsWith('.json'))
    .map((e) => e.replace(/\.json$/, ''));

  if (checkpoints.length === 0) {
    return undefined;
  }

  let latest: { batchId: string; timestamp: string } | undefined;

  for (const batchId of checkpoints) {
    try {
      const raw = await readFile(join(dir, `${batchId}.json`), 'utf8');
      const data = JSON.parse(raw) as Record<string, unknown>;
      const timestamp =
        typeof data['checkpointedAt'] === 'string'
          ? data['checkpointedAt']
          : typeof data['updatedAt'] === 'string'
            ? data['updatedAt']
            : '';

      if (latest === undefined || timestamp > latest.timestamp) {
        latest = { batchId, timestamp };
      }
    } catch {
      // Skip corrupted checkpoints
    }
  }

  return latest?.batchId;
}
