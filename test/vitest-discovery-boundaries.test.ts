import { describe, expect, it } from 'vitest';
import vitestConfig from '../vitest.config.ts';

describe('vitest discovery boundaries', () => {
  it('discovers repository tests using an explicit test directory pattern', () => {
    expect(vitestConfig.test?.include).toEqual(['test/**/*.test.ts']);
  });

  it('ignores runtime artifact directories during discovery', () => {
    expect(vitestConfig.test?.exclude).toEqual(
      expect.arrayContaining(['**/.miniorg/**', '**/runs/**'])
    );
  });
});
