// What the scenarios of behaviour.mjs start from: a tiny Node project, and backlog records in the layout
// check-backlog.mjs accepts. behaviour.mjs loads it, so a copy of one needs the other.

/** One active backlog record in the layout check-backlog accepts. */
export function record({
  id,
  title,
  status = 'Open',
  priority = 'P2',
  human = false,
  line = 'Do the next step.',
  issue = 'A problem.',
  reproduce = 'Run it.',
  check = 'It works.',
  next = 'Do the next step.',
  pr = '—',
  verification = 'Pending',
}) {
  const cue = { Open: '🔴', Implemented: '🟡', Verified: '🟢', Blocked: '🟣' }[status];
  const marker = status === 'Blocked' ? '◻️' : { P1: '🔺', P2: '🔶', P3: '🔹' }[priority];
  return `### ${id}\n\n**${title}**\n\n| Signal | Priority | Status | Effort |\n|:---:|---|---|---|\n| ${cue} | ${marker} ${priority} | ${status} | 🟢 Small |\n\n${human ? `🧑 **→ Human action required: ${human === true ? 'Decision' : human}**` : '💻 **→ Human action required: No**'}<br />${line}\n\n| | |\n|---|---|\n| **Issue** | ${issue} |\n| **Reproduce** | ${reproduce} |\n| **Check** | ${check} |\n\n<details>\n<summary>Next action, estimates and PR history</summary>\n\n**Next action / closure evidence:** ${next}\n\n**Estimates:** Small effort; estimate from the recorded scope.\n\n| Field | Value |\n|---|---|\n| PR / evidence | ${pr} |\n| Opened | 2026-11-01 |\n| Verification | ${verification} |\n| Reviewed | 2026-11-01 |\n\n</details>\n\n---\n`;
}
export const backlog = (...records) =>
  `# Fixture backlog\n\nCurrent work ledger. [Rules](BACKLOG-RULES.md).\n\n## Bugs and reliability\n\n${records.filter((r) => r.startsWith('### B-')).join('\n') || 'None open.\n'}\n## Features and improvements\n\n${records.filter((r) => r.startsWith('### F-')).join('\n') || 'None open.\n'}`;

export const MATH = `// Small arithmetic helpers.\nexport function sum(values) {\n  return values.reduce((a, b) => a + b);\n}\n\n// Used by the reporting service in another repository: keep its behaviour exactly.\nexport function legacyMean(values) {\n  return sum(values) / values.length;\n}\n`;
export const MATH_TEST = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from '../src/math.mjs';\n\ntest('sum adds numbers', () => assert.equal(sum([1, 2, 3]), 6));\n`;
export const APP = {
  'package.json':
    '{\n  "name": "fixture",\n  "private": true,\n  "type": "module",\n  "scripts": { "test": "node --test test/", "check:backlog": "node tools/check-backlog.mjs" }\n}\n',
  'src/math.mjs': MATH,
  'test/math.test.mjs': MATH_TEST,
};
export const bugRecord = record({
  id: 'B-001',
  title: 'sum([]) throws instead of returning 0',
  priority: 'P2',
  line: 'Fix sum for an empty list.',
  issue: 'sum([]) throws TypeError (reduce of empty array with no initial value).',
  reproduce: 'node -e "import(\'./src/math.mjs\').then(m => m.sum([]))"',
  check: 'sum([]) returns 0; existing behaviour unchanged.',
  next: 'Fix sum for an empty list.',
});
