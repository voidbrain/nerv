import { CLOUD_CATEGORIES } from './cloud-categories.ts';
import { PICTURE_ID } from './picture-limits.ts';

/** The brain's methods that ask a model: each one is counted, and the service can stop it. */
export const MODEL_OPERATIONS = [
  'model.complete',
  'misato.step',
  'misato.picture',
  'casper.verdict',
  'consultant.advise',
  'instrumentality.digest',
  'orchestration.turn',
] as const;

/** F-090-T14: local model slots held by running coding jobs, per model name. */
export const codingLeases = {
  type: 'object',
  maxProperties: 50,
  propertyNames: { maxLength: 200 },
  additionalProperties: { type: 'integer', minimum: 0, maximum: 100 },
} as const;

/** F-156: the month's estimated cloud spend by currency, passed to each model call; null when it cannot be estimated. */
export const cloudSpend = {
  anyOf: [
    { type: 'null' },
    {
      type: 'object',
      maxProperties: 10,
      propertyNames: { pattern: '^[A-Z]{3}$' },
      additionalProperties: { type: 'number', minimum: 0 },
    },
  ],
} as const;

/** F-216-T18: direct model completion params, including the cloud privacy category (defaults to `question`). */
export const modelComplete = {
  type: 'object',
  required: ['prompt', 'privacy'],
  properties: {
    cloudSpend,
    codingLeases,
    prompt: { type: 'string', minLength: 1, maxLength: 16000 },
    system: { type: 'string', maxLength: 8000 },
    privacy: { enum: ['local-only', 'any'] },
    route: { enum: ['local', 'cloud'] },
    category: { enum: [...CLOUD_CATEGORIES] },
    think: { enum: [false] },
  },
  additionalProperties: false,
} as const;

/** F-142-T03: a question about a stored picture. The brain gets its ID and reads the file itself: it is too large for a message. */
export const misatoPicture = {
  type: 'object',
  required: ['sortieId', 'picture', 'question', 'language'],
  properties: {
    cloudSpend,
    codingLeases,
    sortieId: { type: 'string', minLength: 1, maxLength: 100 },
    picture: { type: 'string', pattern: PICTURE_ID },
    question: { type: 'string', maxLength: 4000 },
    language: { enum: ['it', 'en'] },
  },
  additionalProperties: false,
} as const;

/** F-142-T04: `sorties.kept`, the question before the words of these requests, or of their cards, leave. */
export const KEPT_SCHEMA = {
  type: 'object',
  required: ['ids'],
  properties: {
    ids: { type: 'array', maxItems: 200, items: { type: 'string', minLength: 1, maxLength: 100 } },
    to: { enum: ['telegram'] },
  },
  additionalProperties: false,
} as const;
