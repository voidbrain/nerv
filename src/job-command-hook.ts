import { readFileSync } from 'node:fs';
import { jobHookOutput } from './job-commands.ts';

/** B-375: the `claude` CLI's PreToolUse hook for a job's Bash calls; argv[2] is the job's worktree. */
const input = JSON.parse(readFileSync(0, 'utf8')) as { tool_input?: { command?: unknown } };
process.stdout.write(JSON.stringify(jobHookOutput(input.tool_input?.command, process.argv[2] ?? '')));
