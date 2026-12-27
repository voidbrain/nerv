import { MAX_ADVISER_TOOLS, MAX_WITH_PAGE } from './comms-view.ts';
import { OFFER_NAME } from './mcp.ts';
import { GIT_ACTIONS } from './git-view.ts';
import { HISTORY_LIMIT } from './history.ts';

const history = {
  type: 'object',
  properties: {
    before: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    limit: { type: 'integer', minimum: 1, maximum: HISTORY_LIMIT },
  },
  additionalProperties: false,
};
const empty = { type: 'object', properties: {}, additionalProperties: false };
/**
 * F-004-T11: an answer to one of bricks' five input surfaces, bounded by bricks' own limits (ids 120, choice options
 * 20, order items 50, form fields 12, texts 500/1000/2000). Its values are checked against the surface by bricks'
 * validateSurfaceAnswer in the store, which also refuses an answer over the route's 8 KB body.
 */
const surfaceId = { type: 'string', maxLength: 120 };
const answerNote = (max: number) => ({ anyOf: [{ type: 'string', maxLength: max }, { type: 'null' }] });
const answerShape = (properties: Record<string, unknown>) => ({
  type: 'object',
  required: Object.keys(properties),
  properties,
  additionalProperties: false,
});
const inboxAnswer = {
  anyOf: [
    answerShape({ optionIds: { type: 'array', maxItems: 20, items: surfaceId }, other: answerNote(500) }),
    answerShape({ order: { type: 'array', maxItems: 50, items: surfaceId } }),
    answerShape({ decision: { type: 'string', maxLength: 20 }, until: answerNote(10), reason: answerNote(500) }),
    answerShape({ result: { type: 'string', maxLength: 10 }, note: answerNote(1000) }),
    answerShape({
      values: {
        type: 'object',
        maxProperties: 12,
        additionalProperties: { anyOf: [{ type: 'number' }, { type: 'string', maxLength: 2000 }, { type: 'null' }] },
      },
    }),
  ],
};
const workerContext = {
  type: 'object',
  required: ['session', 'epoch', 'expires'],
  properties: {
    session: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    epoch: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    expires: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
  additionalProperties: false,
};
const workerLease = {
  ...workerContext,
  required: ['session', 'epoch', 'expires', 'owner', 'id', 'fence', 'key', 'ownerKey'],
  properties: {
    ...workerContext.properties,
    ownerKey: { type: 'string', minLength: 40, maxLength: 128 },
    key: { type: 'string', minLength: 40, maxLength: 128 },
    session: workerContext.properties.session,
    epoch: workerContext.properties.epoch,
    owner: { type: 'string', pattern: '^[A-Z0-9-]{1,16}$' },
    id: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    fence: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  },
};
/** F-121-T09: the owner's approval of a kaji.run, sent with its action (src/peer-approval.ts). */
const peerApproval = {
  type: 'object',
  required: ['token', 'hash', 'expires'],
  properties: {
    token: { type: 'string', pattern: '^[a-f0-9]{32}$' },
    hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    expires: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  },
  additionalProperties: false,
};
const workerItem = {
  type: 'object',
  required: ['id', 'request', 'tool', 'args'],
  properties: {
    deadline: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    id: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    sequence: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    request: { type: 'string', maxLength: 500 },
    tool: { type: 'string', pattern: OFFER_NAME.source },
    args: { type: 'object', maxProperties: 50 },
    pilot: { type: 'string', pattern: '^[a-z0-9-]{1,40}$' },
    approval: peerApproval,
  },
  additionalProperties: false,
};
const outboxResult = {
  type: 'object',
  required: ['id', 'result'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 100 },
    result: { type: 'object' },
    said: {
      type: 'object',
      required: ['base', 'text'],
      properties: {
        base: { type: 'string', minLength: 1, maxLength: 60 },
        text: { type: 'string', minLength: 1, maxLength: 600 },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};
/** F-090-T14: local model slots held by running coding jobs, per model name. */
const codingLeases = {
  type: 'object',
  maxProperties: 50,
  propertyNames: { maxLength: 200 },
  additionalProperties: { type: 'integer', minimum: 0, maximum: 100 },
};
/** F-156: the month's estimated cloud spend by currency, passed to each model call; null when it cannot be estimated. */
const cloudSpend = {
  anyOf: [
    { type: 'null' },
    {
      type: 'object',
      maxProperties: 10,
      propertyNames: { pattern: '^[A-Z]{3}$' },
      additionalProperties: { type: 'number', minimum: 0 },
    },
  ],
};
export const methodSchemas = {
  'coding.modelLeases': { type: 'object', additionalProperties: false },
  'coding.list': { type: 'object', additionalProperties: false },
  'lanes.next': { type: 'object', additionalProperties: false },
  'lanes.propose': {
    type: 'object',
    required: ['refs', 'model'],
    properties: {
      refs: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'string', maxLength: 120 } },
      runner: { type: 'string', maxLength: 40 },
      model: { type: 'string', maxLength: 60 },
      capUsd: { type: 'number', exclusiveMinimum: 0 },
      jobs: { type: 'integer', minimum: 1, maximum: 30 },
      until: { type: 'string', maxLength: 40 },
    },
    additionalProperties: false,
  },
  'coding.runs': {
    type: 'object',
    properties: {
      q: { type: 'string', maxLength: 200 },
      run: { type: 'string', maxLength: 200 },
      project: { type: 'string', maxLength: 200 },
      agent: { type: 'string', maxLength: 200 },
      result: { enum: ['running', 'finished', 'no-changes', 'failed', 'stopped'] },
      by: { enum: ['queue', 'hand'] },
      queue: { type: 'integer', minimum: 0, maximum: 99 },
      since: { type: 'string', maxLength: 40 },
      until: { type: 'string', maxLength: 40 },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      before: { type: 'string', maxLength: 200 },
    },
    additionalProperties: false,
  },
  'coding.output': {
    type: 'object',
    required: ['jobId', 'after'],
    properties: {
      jobId: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,80}$' },
      after: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  'coding.actions': {
    type: 'object',
    required: ['jobId', 'after'],
    properties: {
      jobId: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,80}$' },
      after: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  'queue.startStep': {
    type: 'object',
    required: ['queue', 'batch', 'step', 'approval'],
    properties: {
      queue: { type: 'integer', minimum: 1, maximum: 8 },
      batch: { type: 'integer', minimum: 1 },
      step: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,40}:[A-Z]-\\d{3}-T\\d{2}$' },
      approval: { type: 'string', pattern: '^[a-zA-Z0-9-]{1,80}$' },
      retry: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  // F-185-T34: a batch started under the queue's grant; the card is checked again by parseStartBatchCard.
  'queue.coverBatch': {
    type: 'object',
    required: ['grant', 'request', 'card'],
    properties: {
      grant: { type: 'string', pattern: '^[a-zA-Z0-9-]{1,80}$' },
      request: { type: 'string', maxLength: 4000 },
      card: { type: 'object' },
    },
    additionalProperties: false,
  },
  // F-268-T03: the owner's Save of the queues; Store.saveQueueSetting checks the setting. The server sets `by`.
  'queue.saveSetting': {
    type: 'object',
    required: ['setting', 'by'],
    properties: { setting: { type: 'object' }, by: { enum: ['page', 'phone'] } },
    additionalProperties: false,
  },
  'queue.goOn': {
    type: 'object',
    required: ['go', 'by'],
    properties: {
      go: {
        type: 'object',
        required: ['queue', 'provider', 'on'],
        properties: {
          queue: { type: 'integer', minimum: 1, maximum: 8 },
          provider: { enum: ['claude', 'codex'] },
          on: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      by: { enum: ['page', 'phone'] },
    },
    additionalProperties: false,
  },
  'queue.landGreen': {
    type: 'object',
    required: ['repo'],
    properties: { repo: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,80}$' } },
    additionalProperties: false,
  },
  'queue.stopJob': {
    type: 'object',
    required: ['queue'],
    properties: { queue: { type: 'integer', minimum: 1, maximum: 8 } },
    additionalProperties: false,
  },
  'usage.cloudSpend': {
    type: 'object',
    required: ['since'],
    properties: { since: { type: 'string', pattern: '^\\d{4}-\\d{2}-01T00:00:00\\.000Z$' } },
    additionalProperties: false,
  },
  'usage.begin': {
    type: 'object',
    required: ['operation'],
    properties: {
      operation: {
        enum: [
          'model.complete',
          'misato.step',
          'casper.verdict',
          'consultant.advise',
          'instrumentality.digest',
          'orchestration.turn',
        ],
      },
    },
    additionalProperties: false,
  },
  'usage.finish': {
    type: 'object',
    required: ['id', 'observation', 'prices'],
    properties: {
      id: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
      observation: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            required: [
              'route',
              'requestedModel',
              'returnedModel',
              'inputTokens',
              'outputTokens',
              'cacheReadTokens',
              'cacheWriteTokens',
              'durationMs',
              'outcome',
            ],
            properties: {
              route: { enum: ['local', 'cloud'] },
              requestedModel: { type: 'string', minLength: 1, maxLength: 200 },
              returnedModel: { type: ['string', 'null'], maxLength: 200 },
              inputTokens: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              outputTokens: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              cacheReadTokens: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              cacheWriteTokens: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              durationMs: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
              outcome: { enum: ['success', 'refused', 'error'] },
            },
            additionalProperties: false,
          },
        ],
      },
      prices: { type: 'array', maxItems: 100, items: { type: 'object', maxProperties: 10 } },
    },
    additionalProperties: false,
  },
  'usage.page': {
    type: 'object',
    properties: {
      before: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: 'integer', minimum: 1, maximum: 20 },
    },
    additionalProperties: false,
  },
  'dashboard.revision': empty,
  'events.cursors': empty,
  'instrumentality.claim': {
    type: 'object',
    required: ['slot', 'now'],
    properties: {
      slot: { type: 'string', pattern: '^(at|idle):[0-9]{4}-[0-9]{2}-[0-9]{2}$' },
      now: { type: 'string', maxLength: 30 },
    },
    additionalProperties: false,
  },
  'instrumentality.finish': {
    type: 'object',
    required: ['id', 'status', 'reason', 'now'],
    properties: {
      id: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
      status: { enum: ['failed', 'completed', 'skipped'] },
      reason: {
        enum: [
          null,
          'local-unavailable',
          'cloud-unavailable',
          'unreadable',
          'unavailable',
          'interrupted',
          'no-exchanges',
        ],
      },
      now: { type: 'string', maxLength: 30 },
    },
    additionalProperties: false,
  },
  'instrumentality.latest': empty,
  'runtime.ping': empty,
  'runtime.doctor': empty,
  'reminders.list': empty,
  'reminders.page': history,
  'inbox.history': history,
  'dashboard.history': {
    type: 'object',
    required: ['since'],
    properties: { since: { type: 'string', minLength: 20, maxLength: 40 } },
    additionalProperties: false,
  },
  'reminders.pending': empty,
  'lists.show': {
    type: 'object',
    required: ['list'],
    properties: { list: { type: 'string', minLength: 1, maxLength: 120 } },
    additionalProperties: false,
  },
  'lists.toggle': {
    type: 'object',
    required: ['itemId'],
    properties: { itemId: { type: 'string', minLength: 1, maxLength: 80 } },
    additionalProperties: false,
  },
  'lists.setDone': {
    type: 'object',
    required: ['itemId'],
    properties: {
      itemId: { type: 'string', minLength: 1, maxLength: 80 },
      done: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  'reminders.add': {
    type: 'object',
    required: ['title', 'due'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 500 },
      due: { type: 'string', maxLength: 64 },
      kind: { type: 'string', maxLength: 32 },
      end: { type: ['string', 'null'], maxLength: 64 },
    },
    additionalProperties: false,
  },
  'reminders.update': {
    type: 'object',
    required: ['id'],
    minProperties: 2,
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      title: { type: 'string', minLength: 1, maxLength: 500 },
      due: { type: 'string', maxLength: 64 },
      kind: { type: 'string', maxLength: 32 },
      end: { type: ['string', 'null'], maxLength: 64 },
    },
    additionalProperties: false,
  },
  'reminders.cancel': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'reminders.done': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'push.key': empty,
  'push.subscribe': {
    type: 'object',
    required: ['endpoint', 'p256dh', 'auth'],
    properties: {
      endpoint: { type: 'string', minLength: 1, maxLength: 1024 },
      p256dh: { type: 'string', minLength: 1, maxLength: 256 },
      auth: { type: 'string', minLength: 1, maxLength: 256 },
      userAgent: { type: 'string', maxLength: 512 },
      deviceId: { type: 'string', pattern: '^[a-f0-9]{16}$' },
    },
    additionalProperties: false,
  },
  'push.forgetDevice': {
    type: 'object',
    required: ['deviceId'],
    properties: { deviceId: { type: 'string', pattern: '^[a-f0-9]{16}$' } },
    additionalProperties: false,
  },
  'push.unsubscribe': {
    type: 'object',
    required: ['endpoint'],
    properties: {
      endpoint: { type: 'string', minLength: 1, maxLength: 1024 },
    },
    additionalProperties: false,
  },
  'push.status': empty,
  'deliveries.record': {
    type: 'object',
    required: ['id', 'channel', 'outcome'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 64 },
      channel: { enum: ['telegram', 'push'] },
      outcome: { enum: ['sent', 'failed', 'opened'] },
      reason: { type: 'string', maxLength: 500 },
    },
    additionalProperties: false,
  },
  'deliveries.fallback': {
    type: 'object',
    required: ['deadlineMs'],
    properties: { deadlineMs: { type: 'integer', minimum: 0, maximum: 86_400_000 } },
    additionalProperties: false,
  },
  'push.opened': {
    type: 'object',
    required: ['receipt'],
    properties: { receipt: { type: 'string', minLength: 1, maxLength: 64 } },
    additionalProperties: false,
  },
  'inbox.read': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' } },
    additionalProperties: false,
  },
  'inbox.answer': {
    type: 'object',
    required: ['id', 'answer'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9_-]+$' },
      answer: inboxAnswer,
    },
    additionalProperties: false,
  },
  'deliveries.unread': {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: { type: 'array', maxItems: 200, items: { type: 'string', minLength: 1, maxLength: 64 } },
    },
    additionalProperties: false,
  },
  'deliveries.state': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
    additionalProperties: false,
  },
  'inbox.list': empty,
  'inbox.brief': {
    type: 'object',
    required: ['message'],
    properties: {
      message: { type: 'string', minLength: 1, maxLength: 4000 },
      day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      beforeStop: { type: 'boolean' },
      inboxOnly: { type: 'boolean' },
      level: { enum: ['urgent', 'important', 'info', 'debug'] },
    },
    additionalProperties: false,
  },
  'inbox.lastBrief': empty,
  'inbox.notice': {
    type: 'object',
    required: ['sortieId', 'message'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      message: { type: 'string', minLength: 1, maxLength: 4000 },
    },
    additionalProperties: false,
  },
  'alerts.ingest': {
    type: 'object',
    required: ['instance', 'language'],
    properties: {
      instance: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' },
      text: { type: 'string', maxLength: 65536 },
      error: { type: 'string', minLength: 1, maxLength: 1000 },
      language: { enum: ['it', 'en'] },
    },
    additionalProperties: false,
  },
  'alerts.reads': empty,
  'approvals.expired': {
    type: 'object',
    required: ['since'],
    properties: { since: { type: 'string', minLength: 10, maxLength: 40 } },
    additionalProperties: false,
  },
  'approvals.pendingIds': {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: { type: 'array', maxItems: 200, uniqueItems: true, items: { type: 'string', pattern: '^[a-f0-9-]{36}$' } },
    },
    additionalProperties: false,
  },
  'approvals.hold': {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: { type: 'array', maxItems: 200, uniqueItems: true, items: { type: 'string', pattern: '^[a-f0-9-]{36}$' } },
    },
    additionalProperties: false,
  },
  'approvals.pending': {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 20 },
      offset: { type: 'integer', minimum: 0, maximum: 10_000 },
    },
    additionalProperties: false,
  },
  'batteries.cards': {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  'batteries.register': {
    type: 'object',
    required: ['packNumber', 'brand', 'batteryType', 'cellCount', 'capacityMah', 'purchaseDate'],
    properties: {
      packNumber: { type: 'integer', minimum: 1, maximum: 9999 },
      series: { type: 'string', minLength: 1, maxLength: 64 },
      seriesColor: { type: 'string', minLength: 1, maxLength: 64 },
      brand: { type: 'string', minLength: 1, maxLength: 64 },
      batteryType: { type: 'string', minLength: 1, maxLength: 64 },
      cellCount: { type: 'integer', minimum: 1, maximum: 12 },
      capacityMah: { type: 'integer', minimum: 50, maximum: 50000 },
      purchaseDate: { type: 'string', minLength: 4, maxLength: 32 },
      initialResistanceMohm: {
        type: 'array',
        items: { type: 'number', minimum: 0.05, maximum: 500 },
        minItems: 1,
        maxItems: 12,
      },
      allowPendingResistance: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  'approvals.decide': {
    type: 'object',
    required: ['id', 'decision', 'source'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      decision: { enum: ['approve', 'reject', 'edit'] },
      // F-011-T08: a paired panel's decision names that panel.
      // B-462: a decision relayed by a paired base names that base as `peer:<base id>`. B-444-T10: the queue supervisor's.
      source: {
        type: 'string',
        pattern: '^(api|dashboard|cli|telegram|queue-supervisor|peer:[A-Za-z0-9._-]{1,64}|panel:[a-f0-9-]{36})$',
      },
      useSuggestedFix: { type: 'boolean' },
      version: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    },
    additionalProperties: false,
  },
  'events.page': {
    type: 'object',
    required: ['sortieId'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      after: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    },
    additionalProperties: false,
  },
  'model.complete': {
    type: 'object',
    required: ['prompt', 'privacy'],
    properties: {
      cloudSpend,
      codingLeases,
      prompt: { type: 'string', minLength: 1, maxLength: 16000 },
      system: { type: 'string', maxLength: 8000 },
      privacy: { enum: ['local-only', 'any'] },
      route: { enum: ['local', 'cloud'] },
      think: { enum: [false] },
    },
    additionalProperties: false,
  },
  'sorties.list': {
    type: 'object',
    properties: {
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      before: { type: 'string', minLength: 10, maxLength: 40 },
      q: { type: 'string', minLength: 1, maxLength: 200 },
    },
    additionalProperties: false,
  },
  'sorties.get': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'actions.shadowVote': {
    type: 'object',
    required: ['sortieId', 'actionId', 'seat', 'vote', 'reason'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      actionId: { type: 'string', minLength: 1, maxLength: 100 },
      seat: { type: 'string', pattern: '^[a-zA-Z0-9._:/-]{1,40}$' },
      vote: { enum: ['approve', 'reject', 'abstain'] },
      reason: { type: 'string', maxLength: 500 },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      durationMs: { type: 'number', minimum: 0 },
      transferMs: { type: 'number', minimum: 0 },
    },
    additionalProperties: false,
  },
  'pilots.unmatched': {
    type: 'object',
    required: ['domain', 'since'],
    properties: {
      domain: { type: 'string', minLength: 1, maxLength: 40 },
      since: { type: 'string', minLength: 10, maxLength: 40 },
    },
    additionalProperties: false,
  },
  'tools.list': empty,
  'tools.call': {
    type: 'object',
    required: ['server', 'tool', 'args', 'fingerprint'],
    properties: {
      server: { type: 'string', pattern: '^[a-z][a-z0-9]{1,15}$' },
      tool: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' },
      args: { type: 'object', maxProperties: 50 },
      fingerprint: { type: 'string', pattern: '^[0-9a-f]{16}$' },
      effect: { type: 'string', minLength: 1, maxLength: 32 },
      eva: { type: 'string', enum: ['00', '01', '02', '03'] },
    },
    additionalProperties: false,
  },
  'worker.refuseApproval': {
    type: 'object',
    required: ['id', 'reason'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      reason: { type: 'string', minLength: 1, maxLength: 500 },
    },
    additionalProperties: false,
  },
  'actions.authorizeApproved': {
    type: 'object',
    required: ['sortieId', 'actionId'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      actionId: { type: 'string', minLength: 1, maxLength: 100 },
    },
    additionalProperties: false,
  },
  'actions.finished': {
    type: 'object',
    required: ['sortieId', 'actionId', 'tool'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      actionId: { type: 'string', minLength: 1, maxLength: 100 },
      tool: { type: 'string', minLength: 1, maxLength: 100 },
      text: { type: 'string', maxLength: 8000 },
      error: { type: 'string', maxLength: 1000 },
      unknown: { type: 'boolean' },
      durationMs: { type: 'number', minimum: 0 },
    },
    additionalProperties: false,
  },
  'sorties.closedSince': {
    type: 'object',
    required: ['since'],
    properties: { since: { type: 'string', minLength: 10, maxLength: 40 } },
    additionalProperties: false,
  },
  'sorties.timings': {
    type: 'object',
    required: ['since'],
    properties: { since: { type: 'string', minLength: 10, maxLength: 40 } },
    additionalProperties: false,
  },
  'sorties.explain': {
    type: 'object',
    required: ['ref'],
    properties: { ref: { type: 'string', pattern: '^[0-9a-f]{4,36}$' } },
    additionalProperties: false,
  },
  'sorties.spear': {
    type: 'object',
    required: ['id', 'reason'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      reason: { type: 'string', minLength: 1, maxLength: 500 },
    },
    additionalProperties: false,
  },
  'sorties.retry': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'context.intake': {
    type: 'object',
    required: ['sortieId', 'source', 'trust'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      source: { type: 'string', minLength: 1, maxLength: 100 },
      trust: { enum: ['trusted', 'tainted'] },
    },
    additionalProperties: false,
  },
  'watch.poll': empty,
  'watch.recover': empty,
  'watch.claim': empty,
  'watch.get': {
    type: 'object',
    required: ['sortieId'],
    properties: { sortieId: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'watch.plan': {
    type: 'object',
    required: ['sortieId'],
    properties: { sortieId: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'watch.finish': {
    type: 'object',
    required: ['sortieId', 'status', 'reply'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      status: { enum: ['done', 'failed'] },
      reply: { type: 'string', minLength: 1, maxLength: 4000 },
    },
    additionalProperties: false,
  },
  'sorties.open': {
    type: 'object',
    required: ['title'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 500 },
      source: { enum: ['owner', 'misato', 'instrumentality', 'marduk'] },
    },
    additionalProperties: false,
  },
  'sorties.remoteResults': {
    type: 'object',
    required: ['sortieId'],
    properties: { sortieId: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'documents.find': {
    type: 'object',
    required: ['query'],
    properties: { query: { type: 'string', minLength: 1, maxLength: 200 } },
    additionalProperties: false,
  },
  'documents.matches': {
    type: 'object',
    required: ['query'],
    properties: { query: { type: 'string', minLength: 1, maxLength: 200 } },
    additionalProperties: false,
  },
  'sorties.finish': {
    type: 'object',
    required: ['sortieId'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      status: { enum: ['done', 'failed'] },
      reply: { type: 'string', minLength: 1, maxLength: 4000 },
      reason: { type: 'string', minLength: 1, maxLength: 500 },
      durationMs: { type: 'number', minimum: 0 },
      model: { type: 'string', minLength: 1, maxLength: 200 },
      tokensIn: { type: 'integer', minimum: 0 },
      tokensOut: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  'misato.note': {
    type: 'object',
    required: ['sortieId', 'kind', 'payload'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      kind: {
        enum: [
          'misato.request',
          'misato.context.error',
          'misato.step',
          'misato.waiting',
          'misato.consult',
          'pilot.unmatched',
          'skill.applied',
          'skill.refused',
          'kaji.forwarded',
          'kaji.answered',
          'misato.print-route',
        ],
      },
      payload: { type: 'object' },
    },
    additionalProperties: false,
  },
  'misato.resumable': empty,
  'misato.interrupted': {
    type: 'object',
    required: ['before'],
    properties: { before: { type: 'string', minLength: 10, maxLength: 40 } },
    additionalProperties: false,
  },
  'misato.closeInterrupted': {
    type: 'object',
    required: ['sortieId', 'reply'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      reply: { type: 'string', minLength: 1, maxLength: 4000 },
    },
    additionalProperties: false,
  },
  'consultant.advise': {
    type: 'object',
    required: ['request'],
    properties: {
      cloudSpend,
      codingLeases,
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      previousAdvice: { type: 'string', maxLength: 1200 },
      request: { type: 'string', minLength: 1, maxLength: MAX_WITH_PAGE },
      tools: {
        type: 'array',
        maxItems: MAX_ADVISER_TOOLS,
        items: {
          type: 'object',
          required: ['name', 'about'],
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 100 },
            about: { type: 'string', maxLength: 200 },
          },
          additionalProperties: false,
        },
      },
      context: { type: 'array', maxItems: 3, items: { type: 'object' } },
      pilot: {
        type: 'object',
        required: ['name', 'domain', 'model'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 40 },
          name: { type: 'string', minLength: 1, maxLength: 40 },
          domain: { type: 'string', minLength: 1, maxLength: 200 },
          model: { type: 'string', minLength: 1, maxLength: 100 },
          route: { type: 'string', enum: ['local', 'cloud'] },
          provider: { type: 'string', minLength: 1, maxLength: 40 },
          stage: { type: 'string', enum: ['prototype', 'test', 'production'] },
        },
        additionalProperties: false,
      },
      privacy: { type: 'string', enum: ['local-only', 'owner-bases', 'any'] },
      tainted: { type: 'boolean' },
      bases: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          required: ['id', 'name'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 16 },
            name: { type: 'string', minLength: 1, maxLength: 60 },
          },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  'kaji.bases': empty,
  'kaji.records': empty,
  'kaji.lastSeen': empty,
  'kaji.main': empty,
  'kaji.outbox': empty,
  'kaji.outboxCancels': empty,
  'kaji.outboxAttempt': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', pattern: '^[a-f0-9-]{36}$' } },
    additionalProperties: false,
  },
  'kaji.outboxHeld': {
    type: 'object',
    properties: { before: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
    additionalProperties: false,
  },
  'kaji.outboxDone': outboxResult,
  'kaji.outboxProgress': outboxResult,
  'worker.open': {
    type: 'object',
    required: ['owner', 'session', 'key', 'ownerKey'],
    properties: {
      ownerKey: { type: 'string', minLength: 40, maxLength: 128 },
      key: { type: 'string', minLength: 40, maxLength: 128 },
      owner: { type: 'string', pattern: '^[A-Z0-9-]{1,16}$' },
      session: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    },
    additionalProperties: false,
  },
  'worker.close': {
    type: 'object',
    required: ['owner', 'session'],
    properties: {
      owner: { type: 'string', pattern: '^[A-Z0-9-]{1,16}$' },
      session: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    },
    additionalProperties: false,
  },
  'worker.claim': {
    type: 'object',
    required: ['owner', 'item', 'key', 'ownerKey', 'context'],
    properties: {
      ownerKey: { type: 'string', minLength: 40, maxLength: 128 },
      key: { type: 'string', minLength: 40, maxLength: 128 },
      owner: { type: 'string', pattern: '^[A-Z0-9-]{1,16}$' },
      item: workerItem,
      context: workerContext,
    },
    additionalProperties: false,
  },
  'worker.cancel': {
    type: 'object',
    required: ['owner', 'key', 'ownerKey', 'id', 'reason'],
    properties: {
      owner: { type: 'string', pattern: '^[A-Z0-9-]{1,16}$' },
      key: { type: 'string', minLength: 40, maxLength: 128 },
      ownerKey: { type: 'string', minLength: 40, maxLength: 128 },
      id: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
      reason: { type: 'string', minLength: 1, maxLength: 500 },
    },
    additionalProperties: false,
  },
  'worker.finish': {
    type: 'object',
    required: ['lease', 'result'],
    properties: { lease: workerLease, result: { type: 'object' } },
    additionalProperties: false,
  },
  'kaji.add': {
    type: 'object',
    required: ['records'],
    properties: { records: { type: 'array', maxItems: 1000, items: { type: 'object' } } },
    additionalProperties: false,
  },
  'milestones.health': {
    type: 'object',
    required: ['scope', 'subject', 'ok', 'at'],
    properties: {
      scope: { enum: ['base', 'route'] },
      subject: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' },
      ok: { type: 'boolean' },
      at: { type: 'string', minLength: 1, maxLength: 40 },
    },
    additionalProperties: false,
  },
  'kaji.seen': {
    type: 'object',
    required: ['updates'],
    properties: { updates: { type: 'object', maxProperties: 64 } },
    additionalProperties: false,
  },
  'memory.lastRequest': empty,
  'memory.list': {
    type: 'object',
    properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } },
    additionalProperties: false,
  },
  'memory.add': {
    type: 'object',
    required: ['text'],
    properties: { text: { type: 'string', minLength: 1, maxLength: 500 } },
    additionalProperties: false,
  },
  'memory.edit': {
    type: 'object',
    required: ['id', 'text'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      text: { type: 'string', minLength: 1, maxLength: 500 },
    },
    additionalProperties: false,
  },
  'memory.forget': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'memory.share': {
    type: 'object',
    required: ['id', 'shareable'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 }, shareable: { type: 'boolean' } },
    additionalProperties: false,
  },
  'memory.history': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'memory.episodes': {
    type: 'object',
    properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
    additionalProperties: false,
  },
  'memory.exchanges': {
    type: 'object',
    required: ['since', 'until'],
    properties: {
      since: { type: 'string', minLength: 10, maxLength: 40 },
      until: { type: 'string', minLength: 10, maxLength: 40 },
    },
    additionalProperties: false,
  },
  'memory.known': {
    type: 'object',
    required: ['texts'],
    properties: { texts: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 500 } } },
    additionalProperties: false,
  },
  'memory.saveEpisode': {
    type: 'object',
    required: ['since', 'until', 'summary', 'exchanges', 'proposed'],
    properties: {
      runId: { type: 'string', pattern: '^[a-f0-9-]{36}$' },
      since: { type: 'string', minLength: 10, maxLength: 40 },
      until: { type: 'string', minLength: 10, maxLength: 40 },
      summary: { type: 'string', maxLength: 2000 },
      tainted: { type: 'boolean' },
      exchanges: { type: 'integer', minimum: 0 },
      proposed: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  'instrumentality.digest': {
    type: 'object',
    required: ['exchanges'],
    properties: {
      cloudSpend,
      codingLeases,
      exchanges: { type: 'array', maxItems: 200, items: { type: 'object' } },
    },
    additionalProperties: false,
  },
  'memory.recall': {
    type: 'object',
    required: ['text'],
    properties: { text: { type: 'string', minLength: 1, maxLength: 8000 } },
    additionalProperties: false,
  },
  'misato.question': {
    type: 'object',
    required: ['conversation'],
    properties: { conversation: { type: 'string', pattern: '^[a-z]+(:[a-z0-9-]{1,30})?$', maxLength: 40 } },
    additionalProperties: false,
  },
  'misato.ask': {
    type: 'object',
    required: ['sortieId', 'text', 'conversation'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      text: { type: 'string', minLength: 1, maxLength: 4000 },
      conversation: { type: 'string', pattern: '^[a-z]+(:[a-z0-9-]{1,30})?$', maxLength: 40 },
      forwarded: {
        type: 'object',
        required: ['id', 'name'],
        properties: { id: { type: 'string', maxLength: 16 }, name: { type: 'string', maxLength: 100 } },
        additionalProperties: false,
      },
      durationMs: { type: 'number', minimum: 0 },
      tokensIn: { type: 'integer', minimum: 0 },
      tokensOut: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
  'misato.answer': {
    type: 'object',
    required: ['conversation', 'sequence', 'text'],
    properties: {
      conversation: { type: 'string', pattern: '^[a-z]+(:[a-z0-9-]{1,30})?$', maxLength: 40 },
      sequence: { type: 'integer', minimum: 1 },
      text: { type: 'string', minLength: 1, maxLength: 4000 },
    },
    additionalProperties: false,
  },
  'misato.context': {
    type: 'object',
    required: ['conversation'],
    properties: { conversation: { type: 'string', pattern: '^[a-z]+(:[a-z0-9-]{1,30})?$', maxLength: 40 } },
    additionalProperties: false,
  },
  'misato.said': {
    type: 'object',
    required: ['sortieId'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      after: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    },
    additionalProperties: false,
  },
  'misato.claim': {
    type: 'object',
    required: ['sortieId'],
    properties: { sortieId: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'misato.step': {
    type: 'object',
    required: ['request', 'history'],
    properties: {
      cloudSpend,
      codingLeases,
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      watch: {
        type: 'object',
        required: ['readOnly'],
        properties: { readOnly: { type: 'boolean' }, model: { type: 'string', minLength: 1, maxLength: 100 } },
        additionalProperties: false,
      },
      clarification: { type: 'boolean' },
      // F-155-T03: one re-ask of this step on the cloud route after a measurable local failure (Misato only).
      fallbackRoute: { enum: ['cloud'] },
      request: { type: 'string', minLength: 1, maxLength: MAX_WITH_PAGE },
      requestedAt: { type: 'string', minLength: 1, maxLength: 40 },
      history: { type: 'array', maxItems: 12, items: { type: 'object' } },
      context: { type: 'array', maxItems: 3, items: { type: 'object' } },
      memory: { type: 'array', maxItems: 10, items: { type: 'object' } },
      reminders: { type: 'array', maxItems: 10, items: { type: 'object' } },
      remote: { type: 'array', maxItems: 10, items: { type: 'object' } },
      bases: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          required: ['id', 'name'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 16 },
            name: { type: 'string', minLength: 1, maxLength: 60 },
          },
          additionalProperties: false,
        },
      },
      external: {
        type: 'array',
        maxItems: 40,
        items: {
          type: 'object',
          required: ['name', 'effect', 'args', 'about', 'version', 'source'],
          properties: {
            name: { type: 'string', maxLength: 100 },
            effect: { type: 'string', maxLength: 20 },
            args: { type: 'string', maxLength: 1500 },
            about: { type: 'string', maxLength: 700 },
            version: { type: 'string', pattern: '^[0-9a-f]{16}$' },
            source: { type: 'string', pattern: '^mcp:[a-z][a-z0-9]{1,15}$' },
          },
          additionalProperties: false,
        },
      },
      advice: { type: 'string', maxLength: 1200 },
      language: { enum: ['it', 'en'] },
      skill: {
        type: 'object',
        required: ['id', 'version', 'title', 'instructions', 'tools'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 42 },
          version: { type: 'string', minLength: 5, maxLength: 40 },
          title: { type: 'string', minLength: 1, maxLength: 80 },
          instructions: { type: 'string', minLength: 1, maxLength: 8000 },
          tools: { type: 'array', maxItems: 40, items: { type: 'string', minLength: 1, maxLength: 100 } },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
  'actions.preview': {
    type: 'object',
    required: ['sortieId', 'tool'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      tool: { type: 'string', minLength: 1, maxLength: 100 },
      // B-497-T08: only for a print start, to find the slice it names.
      args: { type: 'object', maxProperties: 50 },
    },
    additionalProperties: false,
  },
  // F-216-T11: the owner's press on a coding job (readJobPress made it): no tool or approval can be passed.
  'coding.press': {
    type: 'object',
    required: ['press', 'from'],
    properties: {
      press: { type: 'string', pattern: '^[0-9a-f-]{36}$' },
      from: { enum: ['dashboard', 'phone'] },
      again: { type: 'string', minLength: 1, maxLength: 200 },
      start: {
        type: 'object',
        required: ['repoId', 'agent'],
        properties: {
          repoId: { type: 'string', minLength: 1, maxLength: 200 },
          agent: { type: 'string', minLength: 1, maxLength: 200 },
          model: { type: 'string', minLength: 1, maxLength: 200 },
          stepId: { type: 'string', minLength: 1, maxLength: 200 },
          task: { type: 'string', minLength: 1, maxLength: 7168 },
        },
        additionalProperties: false,
      },
      changes: {
        type: 'object',
        required: ['jobId', 'prompt'],
        properties: {
          jobId: { type: 'string', minLength: 1, maxLength: 200 },
          prompt: { type: 'string', minLength: 1, maxLength: 7168 },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
  // F-174-T02: the signed-in owner's click in this service's own page: no tool or approval can be passed.
  'terminal.opened': {
    type: 'object',
    required: ['folder', 'label', 'device'],
    properties: {
      folder: { type: 'string', minLength: 1, maxLength: 1000 },
      label: { type: 'string', minLength: 1, maxLength: 200 },
      device: { type: 'string', minLength: 1, maxLength: 100 },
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
  'database.used': {
    type: 'object',
    required: ['kind', 'label', 'device', 'ms', 'rows', 'ok'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      kind: { type: 'string', enum: ['db.connect', 'db.query'] },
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
    },
    additionalProperties: false,
  },
  'terminal.openForget': {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string', minLength: 36, maxLength: 36 } },
    additionalProperties: false,
  },
  // F-174-T03: places, folder names and, for the file window (F-174-T13), its file's path; the page's list was checked before (src/terminal-layout.ts).
  'terminal.layout': {
    type: 'object',
    required: ['device'],
    properties: { device: { type: 'string', minLength: 1, maxLength: 100 } },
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
        items: {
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
            x: { type: 'number', minimum: 0, maximum: 1 },
            y: { type: 'number', minimum: 0, maximum: 1 },
            width: { type: 'number', minimum: 0, maximum: 1 },
            height: { type: 'number', minimum: 0, maximum: 1 },
          },
          additionalProperties: false,
        },
      },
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
  // F-087-T16: the owner's words only: no tool, arguments or approval can be passed.
  'printer.pause': {
    type: 'object',
    required: ['words'],
    properties: {
      words: { type: 'string', minLength: 1, maxLength: 80 },
      conversation: { type: 'string', minLength: 1, maxLength: 100 },
      from: { type: 'string', pattern: '^[A-Z0-9-]{2,16}$' },
      id: { type: 'string', pattern: '^[0-9a-f]{32}$' },
    },
    additionalProperties: false,
  },
  // F-087-T16: the sortie of the owner's request, and the paused print another base read: no words for the card.
  'printer.resume': {
    type: 'object',
    required: ['sortieId'],
    properties: {
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      remote: {
        type: 'object',
        required: ['base', 'print'],
        properties: {
          base: { type: 'string', pattern: '^[A-Z0-9-]{2,16}$' },
          print: {
            type: 'object',
            required: ['name', 'id'],
            properties: {
              name: { type: 'string', minLength: 1, maxLength: 80 },
              id: { type: 'string', pattern: '^[0-9a-f]{32}$' },
            },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    },
    additionalProperties: false,
  },
  'actions.act': {
    type: 'object',
    required: ['sortieId', 'tool', 'args', 'stage'],
    properties: {
      worker: workerLease,
      peerApproval,
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      tool: { type: 'string', minLength: 1, maxLength: 100 },
      args: { type: 'object', maxProperties: 50 },
      stage: { enum: ['prototype', 'test', 'production'] },
      casper: {
        type: 'object',
        required: ['seat', 'vote', 'reason'],
        properties: {
          seat: { const: 'casper' },
          vote: { enum: ['approve', 'reject', 'abstain'] },
          reason: { type: 'string', maxLength: 500 },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          durationMs: { type: 'number', minimum: 0 },
        },
        additionalProperties: false,
      },
      extras: {
        type: 'array',
        maxItems: 12,
        items: {
          type: 'object',
          required: ['seat', 'vote', 'reason'],
          properties: {
            seat: { type: 'string', pattern: '^[a-zA-Z0-9._:/-]{1,40}$' },
            vote: { enum: ['approve', 'reject', 'abstain'] },
            reason: { type: 'string', maxLength: 500 },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            shadow: { type: 'boolean' },
            durationMs: { type: 'number', minimum: 0 },
            transferMs: { type: 'number', minimum: 0 },
          },
          additionalProperties: false,
        },
      },
      agency: { type: 'object' },
      agenda: { type: 'object' },
      lane: { type: 'string', pattern: '^lane-[a-f0-9]{8}$' },
    },
    additionalProperties: false,
  },
  'orchestration.turn': {
    type: 'object',
    required: ['callId', 'sortieId', 'role', 'pilot', 'system', 'prompt', 'tainted', 'used'],
    properties: {
      cloudSpend,
      codingLeases,
      callId: { type: 'string', minLength: 1, maxLength: 100 },
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      role: { enum: ['coder', 'reviewer'] },
      pilot: {
        type: 'object',
        required: ['id', 'name', 'model', 'stage'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 40 },
          name: { type: 'string', minLength: 1, maxLength: 40 },
          model: { type: 'string', maxLength: 200 },
          stage: { enum: ['prototype', 'test', 'production'] },
          route: { enum: ['local', 'cloud'] },
          provider: { type: 'string', minLength: 1, maxLength: 100 },
        },
        additionalProperties: false,
      },
      system: { type: 'string', minLength: 1 },
      prompt: { type: 'string', minLength: 1 },
      tainted: { type: 'boolean' },
      used: {
        type: 'array',
        maxItems: 100,
        items: {
          type: 'object',
          required: ['tool', 'tainted'],
          properties: { tool: { type: 'string', minLength: 1, maxLength: 100 }, tainted: { type: 'boolean' } },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  'orchestration.abort': {
    type: 'object',
    required: ['callId'],
    properties: { callId: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  'orchestration.modelReply': {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 100 },
      text: { type: 'string' },
      error: { type: 'string' },
      cloudLimit: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  'casper.verdict': {
    type: 'object',
    required: ['request', 'tool', 'args', 'effect'],
    properties: {
      cloudSpend,
      codingLeases,
      sortieId: { type: 'string', minLength: 1, maxLength: 100 },
      request: { type: 'string', minLength: 1, maxLength: MAX_WITH_PAGE },
      tool: { type: 'string', minLength: 1, maxLength: 100 },
      args: { type: 'object', maxProperties: 50 },
      effect: { enum: ['read', 'write-local', 'write-external', 'irreversible', 'physical'] },
      earlier: {
        type: 'array',
        maxItems: 3,
        items: {
          type: 'object',
          required: ['request'],
          properties: { request: { type: 'string', maxLength: 600 }, reply: { type: 'string', maxLength: 600 } },
          additionalProperties: false,
        },
      },
      bases: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          required: ['id', 'name'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 16 },
            name: { type: 'string', minLength: 1, maxLength: 60 },
          },
          additionalProperties: false,
        },
      },
    },
    additionalProperties: false,
  },
  'models.reload': empty,
  'models.discover': empty,
  'model.warm': empty,
  'inbox.page': {
    type: 'object',
    properties: {
      after: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      afterId: { type: 'string', minLength: 1, maxLength: 100 },
      limit: { type: 'integer', minimum: 1, maximum: 20 },
    },
    additionalProperties: false,
  },
} as const;
export type Method = keyof typeof methodSchemas;
