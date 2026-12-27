/** The nervous process's calls about git: what the Git window did, and the question about Git settings. Plain TypeScript. */
import { recordGitEnd, recordGitStart, type GitUse, type GitUseEnd } from './git-ledger.ts';
import type { GitSettingsDecision } from './git-settings.ts';
import type { Store } from './store.ts';

export type GitCall = 'git.start' | 'git.end' | 'gitSettings.open' | 'gitSettings.answer';

export function gitCall(store: Store, method: GitCall, params: Record<string, unknown>): unknown {
  switch (method) {
    case 'git.start':
      return recordGitStart(store.ledger, params as unknown as GitUse);
    case 'git.end':
      recordGitEnd(store.ledger, params as unknown as GitUseEnd);
      return {};
    case 'gitSettings.open':
      return store.gitSettings?.open() ?? [];
    case 'gitSettings.answer':
      return store.gitSettings?.decide(params as unknown as GitSettingsDecision) ?? 'stale';
  }
}
