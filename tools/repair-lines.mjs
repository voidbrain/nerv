// The eight lines of a repair (docs/agents/repairs.md): one reader for the checks that need them.
// readRepairLines(text) returns { lines, problems }: each line found by its label ("- Trouble: ..." or "Trouble: ..."),
// and a problem for each line that is missing, empty or without what it asks.
export const LABELS = [
  'Trouble',
  'Who handles it',
  'Cause',
  'Repair',
  'If it fails',
  'Proof',
  'Looked for elsewhere',
  'Kept away by',
];

// What each line must contain besides text: [pattern, what is missing].
const ASKS = {
  'Who handles it': [[/takes? over/i, 'who takes over when it does not move in its time (the words "takes over")']],
  Cause: [[/^(?!not known\b)|looks? further/i, 'who looks further when the cause is "not known"']],
  'If it fails': [
    [/\d|\b(once|twice|one|two|three|four|five)\b/i, 'after how many tries'],
    [/\btold\b|\bnotif|\binform/i, 'who is told'],
  ],
  Proof: [[/\bby\b/i, 'by whom and by when (the word "by")']],
  'Looked for elsewhere': [[/\d|\b(none|zero|no other)\b/i, 'the number found (a figure, or "none")']],
  'Kept away by': [
    [/^(?!nothing\b)|\b(why|because|no machine|cannot|can't)\b/i, 'why no machine can, when it says "nothing"'],
    [/^(?!nothing\b)|\bjudges?\b/i, 'who judges, when it says "nothing"'],
    [
      /^nothing\b|\b(check|script|skill|role|rule|procedure|page)\b/i,
      'what names it: a check, script, skill, role, rule or procedure',
    ],
  ],
};

// what a form holds before somebody fills it in
const EMPTY = /^(?:[\s.…?–-]*|(?:todo|tbd|n\/a)[\s.]*)$/i;

export function readRepairLines(text, labels = LABELS, asks = ASKS) {
  const lines = {};
  let open = null; // the label whose text may go on in the next line
  for (const raw of String(text)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:[-*]\s+)?(?:\*\*)?([A-Za-z][A-Za-z ]*?)(?:\*\*)?:(?:\*\*)?\s*(.*)$/);
    const label = m && labels.find((l) => l.toLowerCase() === m[1].trim().toLowerCase());
    if (label) {
      open = label in lines ? null : label;
      if (open) lines[label] = m[2].trim();
    } else if (!raw.trim() || /^\s*(?:[-*]\s|#)/.test(raw)) open = null;
    else if (open) lines[open] = `${lines[open]} ${raw.trim()}`.trim();
  }
  const problems = [];
  for (const label of labels) {
    if (!(label in lines)) {
      problems.push(`${label}: line missing`);
      continue;
    }
    if (EMPTY.test(lines[label])) {
      problems.push(`${label}: line empty`);
      continue;
    }
    for (const [pattern, missing] of asks[label] ?? [])
      if (!pattern.test(lines[label])) problems.push(`${label}: needs ${missing}`);
  }
  return { lines, problems };
}

// F-173-T58: what a record closes with. The words of a merge, a release and a green run say nothing about the fault
const MERGED =
  /\b(?:merged?|merges|landed|released?|pull request|PR|train|commit|branch|main|CI|checks?|tests?|suite|runs?|green|passed|closed|all|and|as|at|by|in|is|it|its|of|on|the|to|was|were|with)\b|\b[0-9a-f]{7,40}\b/gi;
const TO_COME =
  /\bnot (?:yet\b|(?:been )?(?:seen|shown|proven|tried|looked at)[\s,]+(?:so far|yet)\b)|\b(?:still|yet) to (?:be|see|show|come|do)\b/i;
const CLOSING = {
  'Proof seen': [
    [{ test: (line) => !TO_COME.test(line) }, 'what was seen: this one says that it is not there yet'],
    [/\b20\d\d-\d\d-\d\d\b/, 'the day it was seen (YYYY-MM-DD)'],
    [
      { test: (line) => (line.replace(MERGED, ' ').match(/\p{L}{2,}/gu) ?? []).length >= 3 },
      'what was seen, and where, on the thing itself: a merge and a green run are no proof',
    ],
  ],
  'Looked for elsewhere': [
    [/\b(?:projects?|repositor(?:y|ies))\b/i, 'the projects the search covers (how many)'],
    [/\b(?:found|none|no other|nothing)\b/i, 'what was found (a figure and "found", or "none")'],
    ...ASKS['Looked for elsewhere'],
  ],
  'Kept away by': ASKS['Kept away by'],
};
// work:close writes a record's notes as one paragraph: a label or a dated note starts a part of its own there
const PART = new RegExp(
  `(?<=\\s)(?=(?:[-*] )?(?:\\*\\*)?(?:${[...LABELS, 'Proof seen'].join('|')})(?:\\*\\*)?:|(?<!Proof seen: )20\\d\\d-\\d\\d-\\d\\d: )`,
);

/** A record's text with each label, or dated note, at the start of a line of its own. */
export const apart = (text) => text.split(PART).join('\n');

/** What the text of a closed bug record lacks: a line written more than once is read where it is filled in. */
export function closingProblems(text) {
  const parts = text.split(PART);
  return Object.keys(CLOSING).flatMap((label) => {
    const said = parts.map((p) => readRepairLines(p, [label], CLOSING)).filter((r) => label in r.lines);
    return (said.find((r) => !r.problems.length) ?? said.at(-1))?.problems ?? [`${label}: line missing`];
  });
}
