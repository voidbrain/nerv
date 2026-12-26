// @ts-check
// B-616-T01: a Gauntlet run that did not pass says which cases failed and why, so a failure on a loaded machine
// explains itself instead of reading "false !== true".
import { readFileSync } from 'node:fs';

/**
 * The message for an assertion on a run's `passed`: each case of the evidence file that did not pass, with its
 * status and error.
 * @param {string} evidenceFile the run's --out file
 * @returns {string}
 */
export function failedCases(evidenceFile) {
  try {
    const results = JSON.parse(readFileSync(evidenceFile, 'utf8')).results ?? [];
    const failed = results.filter((/** @type {any} */ r) => r.status !== 'passed');
    return (
      `${failed.length} of ${results.length} cases did not pass:\n` +
      failed.map((/** @type {any} */ r) => `  ${r.id}: ${r.status} ${r.error ?? ''}`).join('\n')
    );
  } catch (e) {
    return `the evidence file ${evidenceFile} could not be read: ${e instanceof Error ? e.message : e}`;
  }
}
