// B-157, B-444-T17: the macOS-only Node test list (`MACOS_NODE_TESTS`) and its checks (`darwinOnlyTests`, `verdict`),
// kept apart from tools/macos-node-tests.mjs so `check:test-lists` does not import the suite runner.

export const MACOS_NODE_TESTS = [
  'test/b491-opencode-job-join.test.ts',
  'test/b491-opencode-sandbox.test.ts',
  'test/agy-usage.test.ts',
  'test/api-credit-proxy.test.ts',
  'test/apps-job-ports.test.ts',
  'test/b493-agy-leftovers.test.ts',
  'test/b493-agy-reach.test.ts',
  // B-493-T10: what macOS shows of a program that ties it to a job.
  'test/b591-process-tree.test.ts',
  'test/desktop-macos-driver.test.ts',
  'test/egress-proxy.test.ts',
  'test/eva-classes-runner.test.ts',
  'test/eva-gate.test.ts',
  'test/eva-job-user.test.ts',
  'test/eva-jobs.test.ts',
  'test/eva-pool.test.ts',
  'test/eva-runner.test.ts',
  'test/f232-agy-job-join.test.ts',
  'test/outside-agent-tool.test.ts',
  'test/remote-files.test.ts',
  'test/ssh-terminal.test.ts',
  'test/terminal-cli.test.ts',
  'test/terminal-drop-macos.test.ts',
  'test/terminal-end.test.ts',
  'test/terminal-guard.test.ts',
  'test/terminal-talk.test.ts',
  'test/terminal-hang-up.test.ts',
  'test/terminal-host-job.test.ts',
  'test/terminal-host.test.ts',
  'test/terminal-stop-paths.test.ts',
  'test/terminal-unguarded.test.ts',
  'test/update-doctor-slow.test.ts',
  'test/update-foreground-runtime.test.ts',
  'test/update-progress.test.ts',
  'test/update-start-again.test.ts',
];

/** Test files with a skip that only macOS satisfies: a darwin or sandbox-exec condition, or the moved-service fixture. */
export function darwinOnlyTests(files, read) {
  const gate = /skip\b.*(platform [!=]== 'darwin'|isDarwinWithSandbox|hasHostSandbox)/;
  return files
    .filter((file) => /\.test\.(ts|mjs)$/.test(file))
    .filter((file) => {
      const text = read(file);
      return (
        text.includes('./moved-service-fixture.ts') ||
        text.split('\n').some((line) => gate.test(line) && !line.includes("'linux'"))
      );
    })
    .sort();
}

/** The run passes only when tests ran and none failed or skipped (node --test TAP summary). */
export function verdict(tap) {
  const count = (name) => Number(new RegExp(`^# ${name} (\\d+)$`, 'm').exec(tap)?.[1] ?? 0);
  const tests = count('tests'),
    fail = count('fail'),
    skipped = count('skipped'),
    cancelled = count('cancelled');
  if (!tests) return { ok: false, why: 'no test ran' };
  if (fail || cancelled) return { ok: false, why: `${fail + cancelled} failed` };
  if (skipped) return { ok: false, why: `${skipped} skipped on macOS` };
  return { ok: true, why: `${tests} passed` };
}
