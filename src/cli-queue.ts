import { databasePath, readScrolls } from './config.ts';
import { Store } from './store.ts';

/** How `nerv queue` is used. */
export const QUEUE_USAGE =
  'Usage: queue N [--json] | queue N freeze STEP… [--note TEXT] [--brief STEP=TEXT]… | queue N done|skip|open STEP [--pr N] [--note TEXT]' +
  ' | queue N start STEP --runner R | queue N end' +
  ' | queue N sweep done|skip|open [--note TEXT] | queue N report --file PATH|- [--hours H [--context-out]] | queue N report --template' +
  ' | queue N sweep [--json] | queue N next | queue N brief | queue release STEP';

/** B-516-T08: `nerv queue release STEP`: a step that finished work holds, let go; it belongs to no one queue. */
export function releaseStep(home: string, step: string | undefined, more: string[]): true {
  if (!step || more.length) throw new Error(QUEUE_USAGE);
  const store = new Store(databasePath(home), readScrolls(home), { home });
  try {
    console.log(store.releaseStep(step));
  } finally {
    store.close();
  }
  return true;
}
