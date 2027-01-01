import type { WorkGraphNode } from './live-index.ts';
import type { ProcessClient } from './process-client.ts';
import type { TaskText } from './queue-undoable.ts';
import type { ShippedReader } from './shipped-work.ts';

/** What the freeze of a queue's next batch reads from (readQueueNext). */
export interface QueueNextOptions {
  home?: string;
  toolsProcess: () => ProcessClient;
  deadlineMs?: number;
  shipped?: ShippedReader;
  tasks?: (steps: readonly string[]) => Promise<ReadonlyMap<string, TaskText>>;
  /** F-256-T13: the repairs of the project keepers, taken before the steps of the live index. */
  first?: () => readonly WorkGraphNode[];
  /** F-185-T42: those at their open-PR limit; `room`: the open batch stands in these, and gets steps of others. */
  full?: (repos: readonly string[]) => ReadonlySet<string>;
  room?: readonly string[] | undefined;
  /** F-185-T78: the only projects the queue takes steps of; none named: every project. */
  projects?: readonly string[] | undefined;
}
