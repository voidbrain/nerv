import type { DatabaseSync } from 'node:sqlite';
import { forgetOpenTerminal, listOpenTerminals, saveOpenTerminal } from '../../src/terminal-layout.ts';
import type { OpenTerminalRecord } from '../../src/terminal-layout.ts';

/** The ids of the open terminals as the service keeps them, without the process between. */
export const openStore = (db: DatabaseSync) => ({
  list: async () => listOpenTerminals(db),
  save: async (entry: OpenTerminalRecord) => saveOpenTerminal(db, entry),
  forget: async (id: string) => forgetOpenTerminal(db, id),
});
