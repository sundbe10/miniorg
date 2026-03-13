import { describe, expect, it } from 'vitest';
import { PmStorySchema } from '../src/llm/schemas/pm.js';

function makeStory(acceptanceCriteria: string[]) {
  return {
    id: 'US-1',
    title: 'Test story',
    dependsOn: [],
    acceptanceCriteria
  };
}

describe('PmStorySchema acceptance criteria validation', () => {
  it('accepts criteria with observable outcome verbs', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['Running `todo add` exits with code 0 and writes data/todos.json'])
    );
    expect(result.success).toBe(true);
  });

  it('accepts criteria with quantifiable signals', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['entities.json contains at least 20 records with name and type fields'])
    );
    expect(result.success).toBe(true);
  });

  it('accepts criteria with observable evidence keywords', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['POST /events returns HTTP 202 with a JSON body containing jobId'])
    );
    expect(result.success).toBe(true);
  });

  it('rejects purely vague quality claims without evidence', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['Improve the user experience'])
    );
    expect(result.success).toBe(false);
  });

  it('accepts criteria with domain-specific actions not in the verb allowlist', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['Users can navigate between scenes using a menu system'])
    );
    expect(result.success).toBe(true);
  });

  it('accepts criteria describing user-facing behavior without technical jargon', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['The application displays a loading indicator while fetching data from the backend'])
    );
    expect(result.success).toBe(true);
  });

  it('accepts criteria describing configuration or setup steps', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['The CLI accepts a --config flag that specifies the configuration directory'])
    );
    expect(result.success).toBe(true);
  });

  it('rejects very short criteria', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['Works OK'])
    );
    expect(result.success).toBe(false);
  });

  it('allows vague words when paired with observable evidence', () => {
    const result = PmStorySchema.safeParse(
      makeStory(['Optimize query performance so the API response time is under 200ms'])
    );
    expect(result.success).toBe(true);
  });
});
