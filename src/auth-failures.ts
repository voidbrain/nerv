// F-138-T02: an auth failure (401/403, invalid_grant, a rejected Web Push JWT) is no longer invisible. Each credential's
// streak and last failure live in one private file in the data home, shared by the processes that use the credentials
// (Telegram in the service, push and Gmail in the store, the cloud key in the brain through the service). The first
// failure of a streak tells the owner once, naming the credential and how to replace it; a later success ends the
// streak silently, and the next failure tells them again. Never a value, prefix or hash of a credential.
import { readFileSync, writeFileSync } from 'node:fs';

export const AUTH_FAILURES_FILE = 'auth-failures.json';

export const AUTH_CREDENTIALS = ['telegram', 'cloud', 'web-push', 'gmail'] as const;
export type AuthCredential = (typeof AUTH_CREDENTIALS)[number];

const WORDS: Record<AuthCredential, { label: string; fix: string }> = {
  telegram: { label: 'The Telegram bot token', fix: 'nerv credentials rotate telegram' },
  cloud: { label: 'The cloud API key', fix: 'nerv credentials rotate cloud' },
  // The Web Push key has no rotate command: a refused JWT has so far been its subject (B-134), set in config.json.
  'web-push': { label: 'The Web Push key', fix: 'check push.subject in config.json, then nerv reload' },
  gmail: { label: 'The Gmail connection', fix: 'nerv gmail connect' },
};

type AuthState = Partial<Record<AuthCredential, { failing: boolean; last: string; why: string }>>;

const read = (file: string): AuthState => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as AuthState;
  } catch {
    return {}; // no auth failure yet
  }
};

export type AuthFailures = ReturnType<typeof authFailures>;

export function authFailures(file: string, notify: (message: string) => void) {
  const write = (all: AuthState) => writeFileSync(file, JSON.stringify(all), { mode: 0o600 });
  return {
    /** `why` is the service's answer (a status, an error code), never the request or the credential. */
    failed(credential: AuthCredential, why: string, at = new Date()) {
      const all = read(file);
      const was = all[credential];
      const reason = why.replace(/[^\x20-\x7e]/g, ' ').slice(0, 120);
      write({ ...all, [credential]: { failing: true, last: at.toISOString(), why: reason } });
      if (!was?.failing) {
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
