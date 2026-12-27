// F-265-T15: the stand-in app on the owner's own Mac, for the check in docs/acceptance/f-265-t08-apps.md. It writes in
// ~/.standin only: the installed copy, a small repository for the Update and the launchd file. It never talks to launchd.
//   node test/fixtures/stand-in-app/by-hand.ts install    version 1.2.0; refuses a ~/.standin that exists
//   node test/fixtures/stand-in-app/by-hand.ts newer      the repository gets version 1.3.0; the app stays as it is
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { standInAgent } from './install.ts';

const base = join(homedir(), '.standin');
const checkout = join(base, 'checkout');
const FILES = ['app.json', 'server.mjs', 'build.mjs'];
process.umask(0o022);

/** Commits what the checkout holds as `version`. NERV reads origin/main and never fetches: no other repository is needed. */
function commit(version: string): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const own = ['user.name=Stand-in', 'user.email=standin@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null'];
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', checkout, ...own.flatMap((o) => ['-c', o]), ...args], { env, encoding: 'utf8' }).trim();
  if (!existsSync(join(checkout, '.git'))) git('init', '-q', '-b', 'main');
  const file = join(checkout, 'app.json');
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), version }, null, 2));
  git('add', '.');
  git('commit', '-q', '-m', `Version ${version}`);
  git('update-ref', '--create-reflog', 'refs/remotes/origin/main', 'HEAD');
  return git('rev-parse', 'HEAD');
}

function install(): void {
  if (existsSync(base)) throw new Error(`${base} exists already: remove it first, as the page says at its end.`);
  for (const folder of [checkout, join(base, 'app'), join(base, 'logs')]) mkdirSync(folder, { recursive: true });
  for (const name of FILES) cpSync(join(import.meta.dirname, name), join(checkout, name));
  const head = commit('1.2.0');
  for (const name of FILES) cpSync(join(checkout, name), join(base, 'app', name));
  const app = JSON.parse(readFileSync(join(checkout, 'app.json'), 'utf8')) as object;
  const installed = { ...app, source: { checkout, commit: head }, build: 'build.mjs' };
  writeFileSync(join(base, 'app/app.json'), JSON.stringify(installed, null, 2));
  const [node, server] = [process.execPath, join(base, 'app/server.mjs')].map((v) => `<string>${v}</string>`);
  const keys = { ProgramArguments: `<array>${node}${server}</array>` };
  writeFileSync(join(base, 'agent.plist'), standInAgent(homedir(), { keys }), { mode: 0o600 });
  console.log(`Stand-in 1.2.0 is in ${base}. It is not registered and does not run.`);
}

const [what, ...more] = process.argv.slice(2);
if (what === 'install' && !more.length) install();
else if (what === 'newer' && !more.length) console.log(`Version 1.3.0 is known as ${commit('1.3.0').slice(0, 7)}.`);
else throw new Error('Usage: by-hand.ts install | newer');
