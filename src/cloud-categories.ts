/**
 * F-156-T02 / F-216-T18: cloud privacy categories, shared by backend and web UI.
 * Plain TypeScript with no Node or framework imports.
 */
export const CLOUD_CATEGORIES = [
  'question',
  'conversation',
  'tool-results',
  'tool-results-tainted',
  'memory-facts',
  'memory-summaries',
  'grover',
  'reminders',
  'code',
] as const;

export type CloudCategory = (typeof CLOUD_CATEGORIES)[number];
export type CloudCategories = Partial<Record<CloudCategory, 'allow' | 'deny'>>;

/** Denied by default unless allowed, except the owner's own question. */
export function cloudCategoryAllowed(categories: CloudCategories | undefined, category: CloudCategory): boolean {
  return (categories?.[category] ?? (category === 'question' ? 'allow' : 'deny')) === 'allow';
}
