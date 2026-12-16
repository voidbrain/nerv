// F-138-T02: an auth failure (401/403, invalid_grant, a rejected Web Push JWT) is no longer invisible. Each credential's
// streak and last failure live in one private file in the data home, shared by the processes that use the credentials
// (Telegram in the service, push and Gmail in the store, the cloud key in the brain through the service). The first
// failure of a streak tells the owner once, naming the credential and how to replace it; a later success ends the
// streak silently, and the next failure tells them again. Never a value, prefix or hash of a credential.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export const AUTH_FAILURES_FILE = 'auth-failures.json';

export type AuthCredential = 'telegram' | 'cloud' | 'web-push' | 'gmail';

/** A credential that flaps (refused, accepted, refused) tells the owner at most once in this window. */
const NOTICE_GAP_MS = 60 * 60_000;

const WORDS: Record<AuthCredential, { label: string; fix: string }> = {
  telegram: { label: 'The Telegram bot token', fix: 'nerv credentials rotate telegram' },
  cloud: { label: 'The cloud API key', fix: 'nerv credentials rotate cloud' },
  // The Web Push key has no rotate command: a refused JWT has so far been its subject (B-134), set in config.json.
  'web-push': { label: 'The Web Push key', fix: 'check push.subject in config.json, then nerv reload' },
  gmail: { label: 'The Gmail connection', fix: 'nerv gmail connect' },
};

type AuthState = Partial<Record<AuthCredential, { failing: boolean; last: string; why: string; told?: string }>>;

const read = (file: string): AuthState => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as AuthState;
  } catch {
    return {}; // no auth failure yet
  }
};

export type AuthFailures = ReturnType<typeof authFailures>;

export function authFailures(file: string, notify: (message: string) => void, clock: () => number = Date.now) {
  // Written whole and renamed into place: a reader in another process never sees half a file.
  const write = (all: AuthState) => {
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(all), { mode: 0o600 });
    renameSync(temporary, file);
  };
  return {
    /** `why` is the service's answer (a status, an error code), never the request or the credential. */
    failed(credential: AuthCredential, why: string) {
      const all = read(file);
      const was = all[credential];
      const now = clock();
      const reason = why.replace(/[^\x20-\x7e]/g, ' ').slice(0, 120);
      const tell = !was?.failing && !(was?.told && now - Date.parse(was.told) < NOTICE_GAP_MS);
      const told = tell ? new Date(now).toISOString() : was?.told;
      write({
        ...all,
        [credential]: { failing: true, last: new Date(now).toISOString(), why: reason, ...(told ? { told } : {}) },
      });
      if (tell) {
        const w = WORDS[credential];
        notify(`${w.label} was refused (${reason}). Replace it: ${w.fix}.`);
      }
    },
    succeeded(credential: AuthCredential) {
      const all = read(file);
      const was = all[credential];
      if (!was?.failing) return;
      write({ ...all, [credential]: { ...was, failing: false } });
    },
  };
}

/** F-138-T03: per credential, whether it is failing and when it last failed, for doctor and the dashboard; no reason. */
export function authFailureSummary(file: string): Partial<Record<AuthCredential, { failing: boolean; last: string }>> {
  return Object.fromEntries(
    Object.entries(read(file)).map(([credential, state]) => [credential, { failing: state.failing, last: state.last }]),
  );
}
