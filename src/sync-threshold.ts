// F-110-T08 (owner decision F-110-T07, b): the Sync Ratio threshold is a setting. Raising it saves at once; lowering it
// asks for the owner's card (the policy.lower_sync tool). The value lives in scrolls.json, the gate's file.
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readScrolls } from './config.ts';
import { validatePolicy } from './policy.ts';

/** Only the owner's approved card runs it; only Store.changeSyncThreshold proposes it, and only for a lowering. */
export const LOWER_SYNC_ABOUT = {
  about:
    "Lowers the Sync Ratio a card must reach to pass without the owner, after the owner's card; raising it needs none.",
  args: '{"from": 0-100, "to": 0-100, below from}',
};

export function checkSyncThreshold(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100)
    throw new Error('The Sync Ratio threshold is a whole number from 0 to 100.');
  return value;
}

/**
 * Saves the threshold into scrolls.json, keeping its other rules and its file mode (a new file is private). An invalid
 * or tamperable file stops the save as it stops startup.
 */
export function writeSyncThreshold(home: string, value: unknown): number {
  checkSyncThreshold(value);
  const file = join(home, 'scrolls.json');
  let rules: Record<string, unknown> = {};
  let mode = 0o600;
  if (existsSync(file)) {
    readScrolls(home);
    rules = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    mode = statSync(file).mode & 0o777;
  }
  const next = { ...rules, syncThreshold: value };
  validatePolicy(next);
  const temporary = join(home, `.scrolls-${randomBytes(8).toString('hex')}`);
  try {
    writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode });
    chmodSync(temporary, mode);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return value as number;
}

/** The executors' last case: policy.lower_sync runs the lowering once the owner approved its card. */
export function executeSyncTool(
  backend: unknown,
  tool: string,
  args: Record<string, unknown>,
  approved: boolean | undefined,
): unknown {
  const lower = (backend as { lowerSyncThreshold?(args: Record<string, unknown>): unknown }).lowerSyncThreshold;
  if (tool !== 'policy.lower_sync') throw new Error('No executor for this tool.');
  if (!lower) throw new Error('The Sync Ratio threshold is not available on this base.');
  if (!approved) throw new Error('policy.lower_sync runs only from the owner’s approved card.');
  return lower.call(backend, args);
}
