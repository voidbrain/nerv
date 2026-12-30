/** The parameters of the nervous process's calls about git (src/git-calls.ts). Plain TypeScript. */
import { GIT_ACTIONS } from './git-view.ts';

export const gitSchemas = {
  // F-241-T06: which of these pull requests, each at the commit a lander would merge, may land.
  'landing.mayMerge': {
    type: 'object',
    required: ['repo', 'prs'],
    properties: {
      repo: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,80}$' },
      prs: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: {
          type: 'object',
          required: ['pr', 'head'],
          properties: { pr: { type: 'integer', minimum: 1 }, head: { type: 'string', pattern: '^[0-9a-f]{40}$' } },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  // F-174-T16: what the Git window is about to do, and how it ended.
  'git.start': {
    type: 'object',
    required: ['action', 'label', 'device'],
    properties: {
      action: { type: 'string', enum: GIT_ACTIONS },
      label: { type: 'string', minLength: 1, maxLength: 200 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      branch: { type: 'string', maxLength: 200 },
      files: { type: 'integer', minimum: 0, maximum: 1000 },
    },
    additionalProperties: false,
  },
  'git.end': {
    type: 'object',
    required: ['sortieId', 'actionId', 'action'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      actionId: { type: 'string', minLength: 1, maxLength: 100 },
      action: { type: 'string', enum: GIT_ACTIONS },
      commit: { type: 'string', pattern: '^[0-9a-f]{40,64}$' },
      refused: { type: 'string', pattern: '^[a-z-]{1,20}$' },
    },
    additionalProperties: false,
  },
  // F-239-T02: the questions about repositories' Git settings after a stop, and the owner's answer to one.
  'gitSettings.open': { type: 'object', properties: {}, additionalProperties: false },
  'gitSettings.answer': {
    type: 'object',
    required: ['repo', 'id', 'answer', 'device'],
    properties: {
      repo: { type: 'string', minLength: 1, maxLength: 200 },
      id: { type: 'string', minLength: 1, maxLength: 64 },
      answer: { type: 'string', enum: ['keep', 'restore'] },
      device: { type: 'string', minLength: 1, maxLength: 100 },
    },
    additionalProperties: false,
  },
} as const;
