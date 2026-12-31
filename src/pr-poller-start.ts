import { nameOpenedPrAsync, transientPushError } from './coding-job.ts';
import { githubLimit } from './github-limit.ts';
import { PrPoller } from './pr-threads.ts';
import type { Store } from './store.ts';

/** F-173-T03, B-438-T02: the one PR poller inside NERV, started by the nervous process (split out for its size ceiling). */
export function startPrPoller(store: Store): PrPoller {
  const poller = new PrPoller(
    store.prThreads,
    undefined,
    {
      name: (naming) => nameOpenedPrAsync(naming),
      transient: transientPushError,
      notify: (message) => store.addCodingJobNotice(message, undefined, undefined, 'info'),
    },
    { spare: () => githubLimit.spare(), refused: () => githubLimit.refuse() },
  );
  poller.start();
  return poller;
}
