#!/usr/bin/env node
// B-493-T07: agy keeps "always allow" rules in its own settings and in a file it shares with the Antigravity app. Only
// the shared ones also apply to a NERV job, which NERV then refuses. This moves them into agy's own settings.
// Usage: node tools/agy-shared-rules.mjs [--general | --undo]
//   --general  leave out rules that name one file, folder or branch
//   --undo     put both files back as they were before the last move
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const shared = join(homedir(), '.gemini', 'config', 'config.json');
const own = join(homedir(), '.gemini', 'antigravity-cli', 'settings.json');
const copy = (file) => `${file}.before-nerv`;
const [option] = process.argv.slice(2);

/** A list of rules as agy writes it; anything else is not touched. */
function rulesOf(list, file) {
  if (!Array.isArray(list) || !list.every((rule) => typeof rule === 'string'))
    throw Error(`${file} has a list of rules this does not know`);
  return list;
}

function move() {
  const from = JSON.parse(readFileSync(shared, 'utf8'));
  const to = JSON.parse(readFileSync(own, 'utf8'));
  const rules = rulesOf(from.userSettings?.globalPermissionGrants?.allow ?? [], shared);
  if (!rules.length) return console.log('Nothing to move: no shared rule applies to a NERV job.');
  to.permissions ??= {};
  const known = rulesOf(to.permissions.allow ?? [], own);
  const leftOut = option === '--general' ? rules.filter((rule) => rule.includes('/')) : [];
  const moved = rules.filter((rule) => !leftOut.includes(rule));
  to.permissions.allow = [...new Set([...known, ...moved])];
  from.userSettings.globalPermissionGrants.allow = [];
  for (const file of [own, shared]) copyFileSync(file, copy(file));
  // agy's own first: stopped in between, a rule is in both, never in neither.
  for (const [file, value] of [
    [own, to],
    [shared, from],
  ])
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
  const show = (list) => list.map((rule) => `  ${rule}`).join('\n');
  console.log(`Moved to agy's own settings (${moved.length}):\n${show(moved)}`);
  if (leftOut.length) console.log(`Left out, each names one file, folder or branch (${leftOut.length}):\n${show(leftOut)}`);
}

function undo() {
  if (![own, shared].every((file) => existsSync(copy(file)))) throw Error('There is no move to undo');
  for (const file of [own, shared]) copyFileSync(copy(file), file);
  console.log('Both files are as they were before the last move.');
}

try {
  if (option && option !== '--general' && option !== '--undo') throw Error(`Unknown option ${option}`);
  if (option === '--undo') undo();
  else move();
} catch (e) {
  console.error(`Stopped: ${e.message}`);
  process.exitCode = 1;
}
