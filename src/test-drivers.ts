import { appendFileSync } from 'node:fs';
import { createCdpBrowserDriver } from './browser-cdp-driver.ts';
import { OpenverseClient } from './openverse.ts';
import { underTestRunner } from './slicer.ts';
import type { Store } from './store.ts';

/** Under the test runner only: what stands in for Bambu Connect and for the browser in a test's Runtime. */
export function useTestDrivers(store: Store, argv: readonly string[]): void {
  // F-121-T02: under the test runner only, a test's Runtime records Bambu Connect hand-offs to a file.
  const bambuLaunchLog = argv.find((arg) => arg.startsWith('--bambu-launch-log='))?.slice(19);
  if (bambuLaunchLog && underTestRunner()) {
    store.bambuLauncher = (importLink) => {
      appendFileSync(bambuLaunchLog, `${importLink}\n`);
      return { opened: true };
    };
  }
  // F-089-T06: under the test runner only, a test's Runtime lets browser.click attach the CDP driver to the fake
  // DevTools endpoint on config.json's debugging port (the default driver refuses under the test runner).
  if (argv.includes('--browser-cdp-test') && underTestRunner()) {
    store.browserDriver = (port) => createCdpBrowserDriver({ port, settleMs: 1 });
  }
  // F-143-T05: under the test runner only, a test's Runtime searches a fake Openverse instead of api.openverse.org.
  const openverse = process.env.NERV_TEST_OPENVERSE_API;
  if (openverse && underTestRunner()) store.openverse = new OpenverseClient({ baseUrl: openverse });
}
