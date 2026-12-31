/**
 * F-256-T86: the owner's decisions in a step's text, for NERV's own closing and for tools/check-step-decisions.mjs, which
 * says what counts. It is here because the tools process loads it and may read src/ alone (B-660). Plain TypeScript.
 */
const OWNER_WORDS = /^\s*Owner\s+\d{4}-\d{2}-\d{2}\b.*\b(decision|decided|approv\w*|standing|always|never|rule)\b/i;
const OFFICIAL_PAGE = /\bdocs\/(?!(?:work|archive)\/)[\w./-]+\.md\b|\bshown in\b|\bnot shown\b/i;

/** The dated decisions of the owner among a step's acceptance lines, when none of the lines names an official page. */
export const decisionsIn = (lines: readonly string[]): string[] =>
  lines.some((l) => OFFICIAL_PAGE.test(l)) ? [] : lines.filter((l) => OWNER_WORDS.test(l));
