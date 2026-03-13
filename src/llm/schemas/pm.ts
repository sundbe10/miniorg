import { z } from 'zod';

const QUANTIFIABLE_SIGNAL_PATTERN = /\b\d+\b|>=|<=|==|at least|at most|within|less than|more than/i;
const OBSERVABLE_EVIDENCE_PATTERN =
  /\b(output|response|json|yaml|markdown|file|folder|directory|path|record|row|field|test|assert(?:ion|ions)?|log|status|code|command|http|stdout|stderr)\b/i;
const VAGUE_QUALITY_PATTERN = /\b(improve|optimi[sz]e|seamless|robust|better|enhance|quality|accura(?:te|cy)|fast|reliable)\b/i;

function isMeasurableAcceptanceCriterion(value: string): boolean {
  const normalized = value.trim();

  if (normalized.length < 10) {
    return false;
  }

  const hasQuantifiableSignal = QUANTIFIABLE_SIGNAL_PATTERN.test(normalized);
  const hasObservableEvidence = OBSERVABLE_EVIDENCE_PATTERN.test(normalized);
  const isVagueQualityClaim = VAGUE_QUALITY_PATTERN.test(normalized);

  // Reject only when the criterion uses vague quality words
  // without any concrete evidence or quantifiable signal to back them up.
  if (isVagueQualityClaim && !hasQuantifiableSignal && !hasObservableEvidence) {
    return false;
  }

  return true;
}

export const PmStorySchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  dependsOn: z.array(z.string().min(1)),
  acceptanceCriteria: z
    .array(
      z.string().min(1).refine(isMeasurableAcceptanceCriterion, {
        message:
          'Acceptance criteria must be measurable and testable with observable outcomes.'
      })
    )
    .min(1)
});

export const PmEpicSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  dependsOn: z.array(z.string().min(1)),
  stories: z.array(PmStorySchema).min(1)
});

export const PmOutputSchema = z.strictObject({
  objective: z.string().min(1),
  scope: z.array(z.string().min(1)).min(1),
  epics: z.array(PmEpicSchema).min(1),
  risks: z.array(z.string().min(1)).min(1),
  constraints: z.array(z.string().min(1)).min(1)
});

export type PmOutput = z.infer<typeof PmOutputSchema>;
export type PmEpic = z.infer<typeof PmEpicSchema>;
export type PmStory = z.infer<typeof PmStorySchema>;
