import { readFileSync } from 'node:fs';
import { jobHookOutput, jobReadHookOutput, READ_TOOLS } from './job-commands.ts';

/**
 * B-375: the `claude` CLI's PreToolUse hook for a job's Bash calls; argv[2] is the job's worktree. B-377: for Read,
 * Glob and Grep it keeps the call inside the worktree.
 */
const input = JSON.parse(readFileSync(0, 'utf8')) as { tool_name?: unknown; tool_input?: { command?: unknown } };
const worktree = process.argv[2] ?? '';
process.stdout.write(
  JSON.stringify(
    (READ_TOOLS as readonly unknown[]).includes(input.tool_name)
      ? jobReadHookOutput(input.tool_name, input.tool_input, worktree)
      : jobHookOutput(input.tool_input?.command, worktree),
  ),
);
