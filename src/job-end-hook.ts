import { readFileSync } from 'node:fs';
import { jobEnd } from './job-finish.ts';
import type { JobHands } from './job-hands.ts';

/**
 * F-258-T07: the `claude` CLI's Stop hook for a job: NERV's checks run when the agent ends, and what fails goes back to it
 * in the same session. argv[2] is the job's worktree, argv[3] what NERV does for the job (`JobHands`).
 */
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => stop.abort());
const [worktree = '', hands = ''] = process.argv.slice(2);
const input = JSON.parse(readFileSync(0, 'utf8')) as { last_assistant_message?: string };
const back = await jobEnd(input, worktree, JSON.parse(hands) as JobHands, stop.signal);
if (back) process.stdout.write(JSON.stringify({ decision: 'block', reason: back }));
