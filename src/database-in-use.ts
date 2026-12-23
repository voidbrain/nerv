import { ownerLanguage } from './config.ts';

/** B-574: "database is locked" (SQLite 5) in the owner's words: what holds the database and what to do. Others stay. */
export function databaseInUse(error: unknown, home?: string): unknown {
  if (!(error instanceof Error) || ((error as { errcode?: number }).errcode ?? 0) % 256 !== 5) return error;
  let language = 'en';
  try {
    language = ownerLanguage(home);
  } catch {
    // an unreadable config: English
  }
  return new Error(
    language === 'it'
      ? 'Un altro processo di NERV sta usando il database: aspetta un minuto e riprova. Se succede ancora, chiudi gli altri comandi nerv aperti. (database is locked)'
      : 'Another NERV process is using the database, so wait a minute and try again. If it happens again, close the other nerv commands that are open. (database is locked)',
    { cause: error },
  );
}
