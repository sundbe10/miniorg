import { cp, readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ShipTemplate } from '../templates.js';

const templatesRoot = fileURLToPath(new URL('../../templates', import.meta.url));

export async function scaffoldTemplateProject(
  template: ShipTemplate,
  workspacePath: string
): Promise<void> {
  const sourcePath = join(templatesRoot, template);

  let entries: Dirent[];
  try {
    entries = await readdir(sourcePath, { withFileTypes: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown template read error';
    throw new Error(`Template source not found at ${sourcePath}: ${message}`);
  }

  await Promise.all(
    entries.map((entry) =>
      cp(join(sourcePath, entry.name), join(workspacePath, entry.name), {
        recursive: true,
        force: true,
        errorOnExist: false
      })
    )
  );
}
