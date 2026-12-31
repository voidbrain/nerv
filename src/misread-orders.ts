/** Orders the owner gave that were misunderstood, each written down with what he meant. Every entry is a case that every model must pass. */

export interface MisreadOrder {
  id: string;
  order: string;
  meant: string;
  recordedAt: string;
}

export interface MisreadSet {
  schemaVersion: 1;
  id: string;
  orders: MisreadOrder[];
}

export interface MisreadCase {
  id: string;
  prompt: string;
  expected: string;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error(`misread order: ${field} must be a non-empty string`);
  return value;
}

function parseOrder(value: unknown): MisreadOrder {
  if (typeof value !== 'object' || value === null) throw new Error('misread order: entry must be an object');
  const entry = value as Record<string, unknown>;
  return {
    id: text(entry.id, 'id'),
    order: text(entry.order, 'order'),
    meant: text(entry.meant, 'meant'),
    recordedAt: text(entry.recordedAt, 'recordedAt'),
  };
}

export function parseMisreadSet(value: unknown): MisreadSet {
  if (typeof value !== 'object' || value === null) throw new Error('misread set must be an object');
  const set = value as Record<string, unknown>;
  if (set.schemaVersion !== 1) throw new Error('misread set: unsupported schemaVersion');
  if (!Array.isArray(set.orders)) throw new Error('misread set: orders must be a list');
  return { schemaVersion: 1, id: text(set.id, 'id'), orders: set.orders.map(parseOrder) };
}

/** Adds an order; the same id again keeps the first entry. */
export function recordMisreadOrder(set: MisreadSet, order: MisreadOrder): MisreadSet {
  const entry = parseOrder(order);
  if (set.orders.some((existing) => existing.id === entry.id)) return set;
  return { ...set, orders: [...set.orders, entry] };
}

export function misreadCases(set: MisreadSet): MisreadCase[] {
  return set.orders.map((entry) => ({ id: entry.id, prompt: entry.order, expected: entry.meant }));
}
