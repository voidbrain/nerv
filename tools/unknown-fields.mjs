// F-173-T74: a tool or route refuses a field it does not know, so a misspelt input is never taken in silence. Copied from
// the project harness `core/tools/`. A tool calls `refuseUnknownFields(input, known, where)` on what it reads; its test
// calls `assertRefusesUnknownFields(run, { known, valid })` with the tool's own list of fields (docs/agents/coverage-guide.md).
import assert from 'node:assert/strict';

/** The fields of `input` that `known` does not list, in the order they were given. */
export function unknownFields(input, known) {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new TypeError('input must be an object');
  return Object.keys(input).filter((key) => !known.includes(key));
}

/** `input` itself when every field is known; otherwise an error that names the place and each unknown field. */
export function refuseUnknownFields(input, known, where) {
  const unknown = unknownFields(input, known);
  if (unknown.length) throw new Error(`${where}: unknown field ${unknown.join(', ')}`);
  return input;
}

/**
 * What `run(input)` refuses with, as text, or null when it takes the input. An error refuses; so does an answer whose
 * `status` is 400 or more (a route), or 1 to 99 (the exit code of a command line).
 */
async function refusal(run, input) {
  let answer;
  try {
    answer = await run(input);
  } catch (error) {
    return String(error?.message ?? error);
  }
  const status = answer?.status;
  if (typeof status !== 'number' || status === 0 || (status >= 100 && status < 400)) return null;
  if (typeof answer.text === 'function') return answer.text();
  return [answer.stdout ?? '', answer.stderr ?? '', JSON.stringify(answer)].join('\n');
}

/**
 * The shared test: `run(input)` (a tool, a command line or a route, sync or async) takes `valid`, and refuses a
 * misspelling of each field in `known` added to it, by its name: an error about something else shows nothing. A project
 * points it at its own list; a field it forgot to list is not tried, so the list is the one the tool reads too.
 */
export async function assertRefusesUnknownFields(run, { known, valid }) {
  const fail = (message) => {
    throw new assert.AssertionError({ message });
  };
  if (!known.length) fail('no known field is given, so nothing is tried');
  const refused = await refusal(run, { ...valid });
  if (refused !== null) fail(`refused its valid input: ${refused}`);
  for (const name of known) {
    let misspelt = `${name}x`;
    while (known.includes(misspelt)) misspelt += 'x';
    // a text and a number: a tool that only dislikes the value refuses one of them and takes the other
    for (const value of ['1', 1]) {
      const why = await refusal(run, { ...valid, [misspelt]: value });
      if (why === null) fail(`took the unknown field ${misspelt} in silence`);
      if (!why.includes(misspelt)) fail(`refused the unknown field ${misspelt} without naming it: ${why}`);
    }
  }
}
