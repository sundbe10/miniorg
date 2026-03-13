import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveShipBriefPath } from '../src/shipPlanResolver.js';

function createWritableBuffer(): { output: Writable; read: () => string } {
  let value = '';
  return {
    output: new Writable({
      write(chunk, _encoding, callback) {
        value += String(chunk);
        callback();
      }
    }),
    read: () => value
  };
}

describe('resolveShipBriefPath', () => {
  let tempDirectory = '';
  let plansDirectory = '';

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), 'miniorg-ship-plan-resolver-'));
    plansDirectory = join(tempDirectory, '.miniorg', 'plans');
    await mkdir(plansDirectory, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempDirectory, { recursive: true, force: true });
  });

  it('returns the provided path without discovery', async () => {
    const result = await resolveShipBriefPath({
      providedPath: 'custom-plan.json',
      cwd: tempDirectory
    });

    expect(result).toBe('custom-plan.json');
  });

  it('throws when no JSON plan files exist', async () => {
    await expect(
      resolveShipBriefPath({
        cwd: tempDirectory
      })
    ).rejects.toThrow('Run `miniorg plan` first.');
  });

  it('auto-selects the only discovered JSON plan file', async () => {
    await writeFile(join(plansDirectory, 'campaign.plan.json'), '{}', 'utf8');
    const { output, read } = createWritableBuffer();

    const result = await resolveShipBriefPath({
      cwd: tempDirectory,
      output
    });

    expect(result).toBe(resolve(plansDirectory, 'campaign.plan.json'));
    expect(read()).toContain('Using discovered plan file ".miniorg/plans/campaign.plan.json"');
  });

  it('prompts for selection when multiple JSON plan files exist', async () => {
    await writeFile(join(plansDirectory, 'alpha.json'), '{}', 'utf8');
    await writeFile(join(plansDirectory, 'beta.json'), '{}', 'utf8');
    const { output, read } = createWritableBuffer();

    const result = await resolveShipBriefPath({
      cwd: tempDirectory,
      input: Readable.from(['2\n']),
      output
    });

    expect(result).toBe(resolve(plansDirectory, 'beta.json'));
    expect(read()).toContain('Multiple JSON plan files found');
    expect(read()).toContain('1. alpha.json');
    expect(read()).toContain('2. beta.json');
  });

  it('re-prompts on invalid selection and supports selecting by filename', async () => {
    await writeFile(join(plansDirectory, 'alpha.json'), '{}', 'utf8');
    await writeFile(join(plansDirectory, 'beta.json'), '{}', 'utf8');
    const { output, read } = createWritableBuffer();

    const result = await resolveShipBriefPath({
      cwd: tempDirectory,
      input: Readable.from(['9\n', 'beta.json\n']),
      output
    });

    expect(result).toBe(resolve(plansDirectory, 'beta.json'));
    expect(read()).toContain('Invalid selection "9"');
  });

  it('fails after exhausting selection attempts', async () => {
    await writeFile(join(plansDirectory, 'alpha.json'), '{}', 'utf8');
    await writeFile(join(plansDirectory, 'beta.json'), '{}', 'utf8');

    await expect(
      resolveShipBriefPath({
        cwd: tempDirectory,
        input: Readable.from(['x\n', '\n', '42\n'])
      })
    ).rejects.toThrow('no valid JSON plan selected');
  });
});
