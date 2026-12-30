/**
 * F-256-T15: the timers of the roles. What a timer runs has no caller, so an error in it would end the whole NERV
 * process, with every role in it: here it is said, and the timer goes on. test/role-timers.test.ts lets no file of a role
 * start one of its own. Plain TypeScript.
 */
type Run = () => unknown;

const safely = (what: string, run: Run) => (): void => {
  const failed = (e: unknown) => console.error(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
  try {
    void Promise.resolve(run()).catch(failed);
  } catch (e) {
    failed(e);
  }
};

/** Runs it every `ms`. */
export const every = (what: string, run: Run, ms: number): NodeJS.Timeout => setInterval(safely(what, run), ms);
/** Runs it once, after `ms`. */
export const later = (what: string, run: Run, ms: number): NodeJS.Timeout => setTimeout(safely(what, run), ms);
