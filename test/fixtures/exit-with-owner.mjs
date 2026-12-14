// @ts-check
// B-382: a fixture process a test spawns (often detached, in its own process group) exits once the test process that
// started it is gone, so a test killed before its `finally` (Ctrl-C, a CI step limit, a timeout) leaves nothing running.
/** Source to prepend to a fixture's code: an unref'd watch that never keeps the fixture alive on its own. */
export const exitWithOwner = (owner = process.pid) =>
  `setInterval(() => { try { process.kill(${owner}, 0); } catch { process.exit(1); } }, 200).unref();`;
