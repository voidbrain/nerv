/**
 * F-256-T13: before the push of a repair that can touch a weakness, all that others would read of it is looked at: branch,
 * title, text, commits, file names and every added line. One that tells is not pushed: the owner is asked, with the
 * reason, and the work stays on this Mac. Any other repair says what it says. Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { repositoryGitEnv } from './coding-job-git-env.ts';
import { KeeperRepairs } from './keeper-repair.ts';
import { KeeperStore } from './keeper.ts';
import { tellingWord } from './neutral-words.ts';

export function checkRepairText(db: DatabaseSync, args: Record<string, unknown>, now = new Date()): void {
  const text = (key: string) => (typeof args[key] === 'string' ? args[key] : '');
  const branch = text('branch').trim();
  const n = Number(/^coding\/k-(\d+)-t\d+-/i.exec(branch)?.[1]);
  if (!n) return;
  const repairs = new KeeperRepairs(db, new KeeperStore(db));
  if (!repairs.delicate(n)) return;
  const told = telling(branch, text);
  if (!told) return;
  const why = `${told.place} says "${told.word}"`;
  const question = `a repair is ready on this Mac, on ${branch}, and is not pushed: ${why}. Reword it, or leave it?`;
  repairs.refused(n, question, now);
  throw new Error(`Nothing was pushed: ${why}, and others would read it. The owner is asked.`);
}

function telling(branch: string, text: (key: string) => string): { place: string; word: string } | null {
  const cwd = text('worktreePath');
  const git = (...rest: string[]) =>
    execFileSync('git', rest, { cwd, encoding: 'utf8', env: repositoryGitEnv(cwd), maxBuffer: 64 * 1024 * 1024 });
  const [base, head] = [`origin/${text('baseBranch')}`, text('head')];
  const said: [place: string, words: string][] = [
    ['its branch', branch],
    ['its title', text('title')],
    ['its text', text('body')],
    ['a commit', git('log', '--format=%B', `${base}..${head}`)],
  ];
  let file = '';
  for (const line of git('diff', '--unified=0', '--no-color', '--no-ext-diff', `${base}...${head}`).split('\n')) {
    if (line.startsWith('+++ ')) said.push(['a file name', (file = line.replace(/^\+\+\+ (?:b\/)?/, ''))]);
    else if (line.startsWith('+')) said.push([file, line]);
  }
  for (const [place, words] of said) {
    const word = tellingWord(words);
    if (word) return { place, word };
  }
  return null;
}

/** F-185-T48: what the job of repair `step` is told now, when a card with `told` covers it; else undefined. */
export function repairText(db: DatabaseSync, step: string, told: string): string | undefined {
  const repairs = new KeeperRepairs(db, new KeeperStore(db));
  const language = (['en', 'it'] as const).find((l) => repairs.onCard(step, l)?.told === told);
  return language && repairs.note(step, language);
}
