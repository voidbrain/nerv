import { GIT_ACTIONS } from './git-view.ts';

/** What the owner does by hand on the Coding page, for the ledger (src/owner-records.ts). */
export const ownerUseSchemas = {
  'database.used': {
    type: 'object',
    required: ['kind', 'label', 'device', 'ms', 'rows', 'ok'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      kind: { type: 'string', enum: ['db.connect', 'db.query', 'db.write'] },
      started: { type: 'boolean', const: true },
      label: { type: 'string', minLength: 1, maxLength: 200 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      ms: { type: 'integer', minimum: 0 },
      rows: { type: 'integer', minimum: 0 },
      ok: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  // F-174-T15: a file saved on the Coding page; its text is no field here.
  'file.saved': {
    type: 'object',
    required: ['label', 'path', 'size', 'device', 'ok'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      label: { type: 'string', minLength: 1, maxLength: 200 },
      path: { type: 'string', minLength: 1, maxLength: 4096 },
      size: { type: 'integer', minimum: 0 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      ok: { type: 'boolean' },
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
} as const;
