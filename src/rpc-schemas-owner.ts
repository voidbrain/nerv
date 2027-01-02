/** What the owner does by hand on the Coding page, for the ledger (src/owner-records.ts), and the owner's threshold setting. */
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
  // F-110-T08: the Sync Ratio threshold; Store.changeSyncThreshold checks the value again.
  'policy.setSyncThreshold': {
    type: 'object',
    required: ['value'],
    properties: { value: { type: 'integer', minimum: 0, maximum: 100 } },
    additionalProperties: false,
  },
  // F-110-T08: the threshold in force, for the Settings panel.
  'policy.syncThreshold': { type: 'object', properties: {}, additionalProperties: false },
} as const;
