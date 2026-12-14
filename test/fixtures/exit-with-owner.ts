// B-382: a fixture process a test spawns (often detached, in its own process group) exits once the test process that
// started it is gone, so a test killed before its `finally` (Ctrl-C, a CI step limit, a timeout) leaves nothing running.
/** Source to add to a fixture's code: an unref'd watch on this test process that never keeps the fixture alive. */
export const exitWithOwner = (): string =>
  `setInterval(() => { try { process.kill(${process.pid}, 0); } catch { process.exit(1); } }, 200).unref();`;
