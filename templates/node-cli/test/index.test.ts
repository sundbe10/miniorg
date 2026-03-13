import { describe, expect, it, vi } from 'vitest';
import { createGreeting, runCli } from '../src/index.js';

describe('node-cli template', () => {
  it('formats greeting output', () => {
    expect(createGreeting('MiniOrg')).toBe('Hello, MiniOrg!');
    expect(createGreeting('   ')).toBe('Hello, world!');
  });

  it('runs the CLI with provided args', () => {
    const writer = vi.fn<(line: string) => void>();

    const exitCode = runCli(['Engineer'], writer);

    expect(exitCode).toBe(0);
    expect(writer).toHaveBeenCalledWith('Hello, Engineer!');
  });
});
