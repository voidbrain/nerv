/**
 * What the owner does by hand on the Coding page, on its way to the ledger: the service asks the process that keeps it
 * (`ownerRecords`), which writes it down (`recordOwnerUse`).
 */
import { recordDatabaseUse, type DatabaseUse } from './database-ledger.ts';
import { recordFileSave } from './file-ledger.ts';
import type { FileSave } from './files-view.ts';
import { recordGitEnd, recordGitStart, type GitUse, type GitUseEnd, type GitUseStarted } from './git-ledger.ts';
import type { Ledger } from './ledger.ts';

export const ownerRecords = (keeper: { call(method: string, params: Record<string, unknown>): Promise<unknown> }) => ({
  /** F-174-T18: a look into a database. */
  database: (use: DatabaseUse) => keeper.call('database.used', { ...use }) as Promise<string>,
  /** F-174-T15: a file saved in the file window. */
  file: (save: FileSave) => keeper.call('file.saved', { ...save }) as Promise<string>,
  /** F-174-T16: what the Git window does, through the gate before and written down after. */
  git: {
    start: (use: GitUse) => keeper.call('git.start', { ...use }) as Promise<GitUseStarted>,
    end: async (use: GitUseEnd) => void (await keeper.call('git.end', { ...use })),
  },
});

export type OwnerUseMethod = 'database.used' | 'file.saved' | 'git.start' | 'git.end';
/** `params` passed the method's schema (src/rpc-schemas-owner.ts). */
export function recordOwnerUse(ledger: Ledger, method: OwnerUseMethod, params: unknown): unknown {
  switch (method) {
    case 'database.used':
      return recordDatabaseUse(ledger, params as DatabaseUse);
    case 'file.saved':
      return recordFileSave(ledger, params as FileSave);
    case 'git.start':
      return recordGitStart(ledger, params as GitUse);
    case 'git.end':
      recordGitEnd(ledger, params as GitUseEnd);
      return {};
  }
}
