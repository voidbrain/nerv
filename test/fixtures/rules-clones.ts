import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { gitCommandEnv } from '../../src/coding-job.ts';

/** F-256-T14: clones as the live index keeps them (<clones>/<project>.git), each with one commit of invented files. */
export function rulesClones(root = mkdtempSync(join(tmpdir(), 'nerv-rules-clones-'))) {
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      env: gitCommandEnv(),
      encoding: 'utf8',
    }).trim();
  return {
    clones: root,
    /** A new commit on the project's main, which holds these files and no others. */
    commit(project: string, files: Record<string, string>): string {
      const work = mkdtempSync(join(root, 'work-'));
      git('init', '-q', '-b', 'main', work);
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(work, path)), { recursive: true });
        writeFileSync(join(work, path), text);
      }
      git('-C', work, 'add', '-A');
      git('-C', work, 'commit', '-q', '-m', 'invented');
      rmSync(join(root, `${project}.git`), { recursive: true, force: true });
      git('clone', '-q', '--bare', work, join(root, `${project}.git`));
      return git('-C', work, 'rev-parse', 'HEAD');
    },
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
