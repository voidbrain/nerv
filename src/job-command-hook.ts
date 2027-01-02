import { readFileSync } from 'node:fs';
import { pilotHookOutput } from './coding-pilots.ts';
import { HELPER_TOOLS, jobHelperHookOutput, jobHookOutput, jobReadHookOutput, READ_TOOLS } from './job-commands.ts';

/**
 * B-375: the `claude` CLI's PreToolUse hook for a job's Bash calls; argv[2] is the job's worktree. B-377: for Read,
 * Glob and Grep it keeps the call inside the worktree. B-561: of the helper agents it lets only Explore start.
 */
const input = JSON.parse(readFileSync(0, 'utf8')) as { tool_name?: unknown; tool_input?: { command?: unknown } };
const worktree = process.argv[2] ?? '';
// F-193-T19: argv[3], when a pilot runs the job, is its name and rights as JSON; they are checked before the job's rules.
const pilot = process.argv[3];
process.stdout.write(
  JSON.stringify(
    pilot !== undefined
      ? pilotHookOutput(pilot, input.tool_name, input.tool_input, worktree)
      : (READ_TOOLS as readonly unknown[]).includes(input.tool_name)
        ? jobReadHookOutput(input.tool_name, input.tool_input, worktree)
        : (HELPER_TOOLS as readonly unknown[]).includes(input.tool_name)
          ? jobHelperHookOutput(input.tool_name, input.tool_input)
          : jobHookOutput(input.tool_input?.command, worktree),
  ),
);
