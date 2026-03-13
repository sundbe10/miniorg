import { mkdir, readdir, readFile as readUtf8File, writeFile as writeUtf8File } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { ensurePathWithinWorkspace } from './guardrails.js';

export type TreeEntry = {
  path: string;
  type: 'file' | 'directory';
};

async function walkTree(
  workspaceRoot: string,
  currentDirectory: string,
  entries: TreeEntry[]
): Promise<void> {
  const directoryEntries = await readdir(currentDirectory, { withFileTypes: true });
  directoryEntries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of directoryEntries) {
    const absolutePath = join(currentDirectory, entry.name);
    const relativePath = relative(workspaceRoot, absolutePath);

    if (entry.isDirectory()) {
      entries.push({ path: relativePath, type: 'directory' });
      await walkTree(workspaceRoot, absolutePath, entries);
      continue;
    }

    if (entry.isFile()) {
      entries.push({ path: relativePath, type: 'file' });
    }
  }
}

export async function listTree(workspaceRoot: string, directoryPath = '.'): Promise<TreeEntry[]> {
  const safeWorkspaceRoot = resolve(workspaceRoot);
  const safeDirectoryPath = ensurePathWithinWorkspace(safeWorkspaceRoot, directoryPath, 'directory listing');
  const entries: TreeEntry[] = [];

  await walkTree(safeWorkspaceRoot, safeDirectoryPath, entries);
  return entries;
}

export async function readFile(workspaceRoot: string, filePath: string): Promise<string> {
  const safeFilePath = ensurePathWithinWorkspace(workspaceRoot, filePath, 'file read');
  return readUtf8File(safeFilePath, 'utf8');
}

export async function writeFile(workspaceRoot: string, filePath: string, content: string): Promise<void> {
  const safeFilePath = ensurePathWithinWorkspace(workspaceRoot, filePath, 'file write');
  await mkdir(dirname(safeFilePath), { recursive: true });
  await writeUtf8File(safeFilePath, content, 'utf8');
}
