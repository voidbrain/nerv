/** The parameters of the nervous process's calls about terminals (src/runtime-api.ts). Plain TypeScript. */
/** The page's list was checked before (src/terminal-layout.ts). */
const savedWindow = {
  type: 'object',
  required: ['id', 'folder', 'x', 'y', 'width', 'height'],
  properties: {
    id: { type: 'string', minLength: 36, maxLength: 36 },
    folder: { type: 'string', minLength: 1, maxLength: 200 },
    agent: { type: 'string', minLength: 1, maxLength: 20 },
    conversation: { type: 'string', minLength: 1, maxLength: 100 },
    host: { type: 'string', minLength: 1, maxLength: 100 },
    show: { type: 'string', enum: ['files', 'file', 'database', 'git'] },
    path: { type: 'string', minLength: 1, maxLength: 4096 },
    within: { type: 'string', minLength: 1, maxLength: 4096 },
    state: { type: 'string', enum: ['minimized', 'maximized'] },
    own: { type: 'boolean' },
    x: { type: 'number', minimum: 0, maximum: 1 },
    y: { type: 'number', minimum: 0, maximum: 1 },
    width: { type: 'number', minimum: 0, maximum: 1 },
    height: { type: 'number', minimum: 0, maximum: 1 },
  },
  additionalProperties: false,
} as const;

export const terminalSchemas = {
  // F-174-T02: the signed-in owner's click in this service's own page: no tool or approval can be passed.
  'terminal.opened': {
    type: 'object',
    required: ['folder', 'label', 'device'],
    properties: {
      folder: { type: 'string', minLength: 1, maxLength: 1000 },
      label: { type: 'string', minLength: 1, maxLength: 200 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      unguarded: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  'terminal.closed': {
    type: 'object',
    required: ['id', 'sortieId', 'folder', 'device', 'started', 'ended', 'exitCode', 'bytesIn', 'bytesOut'],
    properties: {
      id: { type: 'string', minLength: 36, maxLength: 36 },
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      folder: { type: 'string', minLength: 1, maxLength: 1000 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      started: { type: 'string', minLength: 20, maxLength: 30 },
      ended: { type: 'string', minLength: 20, maxLength: 30 },
      exitCode: { type: ['integer', 'null'] },
      bytesIn: { type: ['integer', 'null'], minimum: 0 },
      bytesOut: { type: ['integer', 'null'], minimum: 0 },
      mainMoved: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 200 } },
    },
    additionalProperties: false,
  },
  // F-174-T72: a terminal on the host that this base did not open, and the ids of the open ones.
  'terminal.unknown': {
    type: 'object',
    required: ['id', 'seenAt'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      seenAt: { type: 'string', minLength: 20, maxLength: 30 },
    },
    additionalProperties: false,
  },
  // F-174-T41: two connected agent windows: who, when and how many messages, never a text.
  'terminal.talk': {
    type: 'object',
    required: ['sortieId', 'what', 'id', 'other', 'at', 'messages'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      what: { enum: ['connected', 'more', 'ended'] },
      id: { type: 'string', minLength: 36, maxLength: 36 },
      other: { type: 'string', minLength: 36, maxLength: 36 },
      at: { type: 'string', minLength: 20, maxLength: 30 },
      messages: { type: 'integer', minimum: 0 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      why: { enum: ['owner', 'closed', 'service'] },
    },
    additionalProperties: false,
  },
  // F-174-T38: which lines were pasted at an agent's prompt, never the text.
  'terminal.selection': {
    type: 'object',
    required: ['sortieId', 'window', 'file', 'firstLine', 'lastLine', 'from', 'device'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      window: { type: 'string', minLength: 36, maxLength: 36 },
      file: { type: 'string', minLength: 1, maxLength: 1000 },
      firstLine: { type: 'integer', minimum: 1 },
      lastLine: { type: 'integer', minimum: 1 },
      from: { enum: ['file', 'changes', 'compare'] },
      device: { type: 'string', minLength: 1, maxLength: 100 },
    },
    additionalProperties: false,
  },
  'terminal.openList': { type: 'object', properties: {}, additionalProperties: false },
  'terminal.openSave': {
    type: 'object',
    required: ['id', 'sortieId', 'folder', 'device', 'started', 'mains', 'label'],
    properties: {
      id: { type: 'string', minLength: 36, maxLength: 36 },
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      folder: { type: 'string', minLength: 1, maxLength: 1000 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
      started: { type: 'string', minLength: 20, maxLength: 30 },
      mains: { type: 'object', maxProperties: 200, additionalProperties: { type: 'string', maxLength: 100 } },
      label: { type: 'string', minLength: 1, maxLength: 300 },
      unguarded: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  'terminal.openForget': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 36, maxLength: 36 } },
    additionalProperties: false,
  },
  // F-174-T03: places, folder names and, for the file window (F-174-T13), its file's path.
  'terminal.layout': {
    type: 'object',
    required: ['device'],
    properties: {
      device: { type: 'string', minLength: 1, maxLength: 100 },
      screens: { type: 'string', minLength: 1, maxLength: 40 },
      exact: { type: 'boolean' },
      window: { type: 'string', minLength: 1, maxLength: 40 },
    },
    additionalProperties: false,
  },
  'terminal.forgetUnpaired': {
    type: 'object',
    required: ['paired'],
    properties: { paired: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 100 } } },
    additionalProperties: false,
  },
  'terminal.saveLayout': {
    type: 'object',
    required: ['device', 'windows'],
    properties: {
      device: { type: 'string', minLength: 1, maxLength: 100 },
      windows: {
        type: 'array',
        maxItems: 48,
        items: savedWindow,
      },
      screens: { type: 'string', minLength: 1, maxLength: 40 },
    },
    additionalProperties: false,
  },
  'terminal.changeWindow': {
    type: 'object',
    required: ['device', 'id', 'as'],
    properties: {
      device: { type: 'string', minLength: 1, maxLength: 100 },
      id: { type: 'string', minLength: 36, maxLength: 36 },
      as: { anyOf: [savedWindow, { type: 'null' }] },
    },
    additionalProperties: false,
  },
  // F-174-T12: one of the launch buttons' fixed commands (src/terminal-agents.ts).
  'terminal.usedCommands': { type: 'object', properties: {}, additionalProperties: false },
  'terminal.useCommand': {
    type: 'object',
    required: ['line'],
    properties: { line: { type: 'string', minLength: 1, maxLength: 200 } },
    additionalProperties: false,
  },
} as const;
