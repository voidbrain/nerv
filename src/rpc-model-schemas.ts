import { CLOUD_CATEGORIES } from './cloud-categories.ts';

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
