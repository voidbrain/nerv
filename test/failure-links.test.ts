// F-216-T15: resolving untrusted failure paths against a coding job's own commit, link priority, RPC schema and route.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { codingJobWorktree } from '../src/coding-job-view.ts';
import { jobFailurePlaces } from '../src/failure-links-job.ts';
import { resolveFailureLinks, validatePlacesRequest } from '../src/failure-links.ts';
import { candidatePaths } from '../src/failure-places.ts';
import { authorize, validateParams } from '../src/rpc.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

function setupRepo() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-failure-links-'));
  const repoPath = join(root, 'sample');
  const jobId = 'job-12345678';
  const branch = `coding/${jobId}`;
  const worktreePath = codingJobWorktree(repoPath, jobId);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  mkdirSync(join(repoPath, 'src/a'), { recursive: true });
  mkdirSync(join(repoPath, 'src/b'), { recursive: true });
  writeFileSync(join(repoPath, 'src/dates.ts'), 'export const d = 1;\n');
  writeFileSync(join(repoPath, 'src/unchanged.ts'), 'export const u = 1;\n');
  writeFileSync(join(repoPath, 'src/a/dup.ts'), 'export const a = 1;\n');
  writeFileSync(join(repoPath, 'src/b/dup.ts'), 'export const b = 1;\n');
  writeFileSync(join(repoPath, 'outside-secret.ts'), 'export const s = 1;\n');
  writeFileSync(join(repoPath, 'id_rsa'), 'invented-key-file\n');
  git(repoPath, 'init', '-q', '-b', 'main');
  git(repoPath, 'remote', 'add', 'origin', 'https://github.com/example/sample.git');
  git(repoPath, 'add', '.');
  git(repoPath, 'commit', '-qm', 'base');

  mkdirSync(join(root, 'sample.worktrees'), { recursive: true });
  git(repoPath, 'worktree', 'add', '-q', '-b', branch, worktreePath, 'main');
  // Job edits src/dates.ts and commits a symlink inside the repo.
  writeFileSync(join(worktreePath, 'src/dates.ts'), 'export const d = 2;\n');
  symlinkSync('src/dates.ts', join(worktreePath, 'link.ts'));
  git(worktreePath, 'add', 'src/dates.ts', 'link.ts');
  git(worktreePath, 'commit', '-qm', 'job work');
  const head = git(repoPath, 'rev-parse', `refs/heads/${branch}`);

  // Also create an outside file and a sibling worktree to test path escapes.
  const outsideFile = join(root, 'outside.ts');
  writeFileSync(outsideFile, 'export const outside = true;\n');
  const siblingWorktree = codingJobWorktree(repoPath, 'job-99999999');
  mkdirSync(join(siblingWorktree, 'src'), { recursive: true });
  writeFileSync(join(siblingWorktree, 'src/dates.ts'), 'export const sibling = true;\n');

  return {
    root,
    repoPath,
    jobId,
    branch,
    worktreePath,
    head,
    outsideFile,
    siblingWorktree,
    git,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('resolves diff files to Changes, non-diff files to file viewer, then GitHub only when pushed, else plain text', async () => {
  const env = setupRepo();
  try {
    const place = `project:sample/job-${env.jobId}`;
    const baseCtx = {
      repoId: 'sample',
      repoPath: env.repoPath,
      worktreeJob: env.jobId,
      worktreePath: env.worktreePath,
      worktreeExists: true,
      branch: env.branch,
      baseBranch: 'main',
      filesReady: true,
      filePlaces: [place],
    };

    // 1. Diff file opens in Changes (modified side); non-diff file opens in read-only file viewer when available.
    const withViewer = await resolveFailureLinks(baseCtx, [
      'src/dates.ts',
      'dates.ts',
      'src\\dates.ts',
      join(env.worktreePath, 'src', 'dates.ts'),
      'src/unchanged.ts',
      'unchanged.ts',
      'id_rsa',
    ]);
    assert.equal(withViewer.head, env.head);
    assert.deepEqual(withViewer.places['src/dates.ts'], {
      kind: 'changes',
      path: 'src/dates.ts',
      fileIndex: 1,
      modified: true,
    });
    assert.deepEqual(withViewer.places['dates.ts'], withViewer.places['src/dates.ts']);
    assert.deepEqual(withViewer.places['src\\dates.ts'], withViewer.places['src/dates.ts']);
    assert.deepEqual(withViewer.places[join(env.worktreePath, 'src', 'dates.ts')], withViewer.places['src/dates.ts']);
    assert.deepEqual(withViewer.places['src/unchanged.ts'], { kind: 'file', path: 'src/unchanged.ts', place });
    assert.deepEqual(withViewer.places['unchanged.ts'], withViewer.places['src/unchanged.ts']);
    // Key-named file is closed by files.ts and not pushed -> no link.
    assert.equal(withViewer.places['id_rsa'], undefined);

    // 2. Without file viewer and commit NOT pushed: diff file still opens in Changes, non-diff file is plain text.
    const noViewerUnpushed = await resolveFailureLinks({ ...baseCtx, filesReady: false, filePlaces: [] }, [
      'src/dates.ts',
      'src/unchanged.ts',
    ]);
    assert.equal(noViewerUnpushed.places['src/dates.ts']?.kind, 'changes');
    assert.equal(noViewerUnpushed.places['src/unchanged.ts'], undefined);

    // 3. When commit IS pushed to origin: non-diff file links to GitHub at the job's commit.
    env.git(env.repoPath, 'update-ref', `refs/remotes/origin/${env.branch}`, env.head);
    const noViewerPushed = await resolveFailureLinks({ ...baseCtx, filesReady: false, filePlaces: [] }, [
      'src/dates.ts',
      'src/unchanged.ts',
    ]);
    assert.equal(noViewerPushed.places['src/dates.ts']?.kind, 'changes');
    assert.deepEqual(noViewerPushed.places['src/unchanged.ts'], {
      kind: 'github',
      path: 'src/unchanged.ts',
      url: `https://github.com/example/sample/blob/${env.head}/src/unchanged.ts`,
    });

    // 4. When worktree folder is gone and commit was pushed: falls back to GitHub (never dead Changes/file links).
    const gonePushed = await resolveFailureLinks({ ...baseCtx, worktreeExists: false }, [
      'src/dates.ts',
      'src/unchanged.ts',
      join(env.worktreePath, 'src', 'dates.ts'),
    ]);
    assert.deepEqual(gonePushed.places['src/dates.ts'], {
      kind: 'github',
      path: 'src/dates.ts',
      url: `https://github.com/example/sample/blob/${env.head}/src/dates.ts`,
    });
    assert.deepEqual(gonePushed.places[join(env.worktreePath, 'src', 'dates.ts')], gonePushed.places['src/dates.ts']);
    assert.equal(gonePushed.places['src/unchanged.ts']?.kind, 'github');

    // 5. When worktree folder is gone and nothing was pushed: plain text only (never a dead link).
    env.git(env.repoPath, 'update-ref', '-d', `refs/remotes/origin/${env.branch}`);
    const goneUnpushed = await resolveFailureLinks({ ...baseCtx, worktreeExists: false }, [
      'src/dates.ts',
      'src/unchanged.ts',
    ]);
    assert.equal(Object.keys(goneUnpushed.places).length, 0);
  } finally {
    env.cleanup();
  }
});

test('rejects ambiguous bare names, .., outside absolute paths, symlinks, and addresses', async () => {
  const env = setupRepo();
  try {
    const place = `project:sample/job-${env.jobId}`;
    // Replace src/unchanged.ts on disk with a symlink to ensure disk symlink is not opened in file viewer.
    unlinkSync(join(env.worktreePath, 'src/unchanged.ts'));
    symlinkSync(env.outsideFile, join(env.worktreePath, 'src/unchanged.ts'));

    const res = await resolveFailureLinks(
      {
        repoId: 'sample',
        repoPath: env.repoPath,
        worktreeJob: env.jobId,
        worktreePath: env.worktreePath,
        worktreeExists: true,
        branch: env.branch,
        baseBranch: 'main',
        filesReady: true,
        filePlaces: [place],
      },
      [
        'dup.ts',
        '../outside.ts',
        'src/../src/dates.ts',
        'src\\..\\src\\dates.ts',
        join(env.worktreePath, '..', 'outside.ts'),
        env.outsideFile,
        join(env.repoPath, 'src', 'dates.ts'),
        join(env.siblingWorktree, 'src', 'dates.ts'),
        'C:\\Windows\\System32\\drivers\\etc\\hosts',
        'link.ts',
        join(env.worktreePath, 'link.ts'),
        'src/unchanged.ts',
        'https://github.com/example/sample/blob/main/src/dates.ts',
        'http://127.0.0.1:4317/src/dates.ts',
        'file:///etc/passwd',
        'javascript:alert(1)',
        'mailto:a@example.invalid',
        'src/dates.ts\0',
        '.git/config',
        'missing.ts',
      ],
    );
    assert.equal(Object.keys(res.places).length, 0);
  } finally {
    env.cleanup();
  }
});

test('validates HTTP places body and coding.runInfo RPC params and authorization', () => {
  assert.deepEqual(validatePlacesRequest({ paths: ['dates.ts', 'src/a.ts'] }), ['dates.ts', 'src/a.ts']);
  for (const bad of [
    {},
    { paths: 'dates.ts' },
    { paths: [123] },
    { paths: ['a.ts'], extra: true },
    { paths: Array.from({ length: 201 }, (_, i) => `f${i}.ts`) },
    { paths: ['a'.repeat(1025)] },
  ]) {
    assert.throws(() => validatePlacesRequest(bad as Record<string, unknown>));
  }

  validateParams('coding.runInfo', { jobId: 'job-12345678' });
  authorize('coordinator', 'nervous', 'coding.runInfo');
  for (const bad of [{}, { jobId: '' }, { jobId: '../bad' }, { jobId: 'job-12345678', extra: 1 }]) {
    assert.throws(() => validateParams('coding.runInfo', bad));
  }
  assert.throws(() => authorize('brain', 'nervous', 'coding.runInfo'));
  assert.throws(() => authorize('interface', 'coordinator', 'coding.runInfo'));
});

test('POST /api/coding/jobs/:id/places enforces auth, validation and returns resolved places', async () => {
  const env = setupRepo();
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  Object.assign(store, {
    codingJobPlaces: (
      jobId: string,
      paths: readonly string[],
      opts: { filesReady: boolean; filePlaces?: readonly string[] },
    ) =>
      jobId === env.jobId
        ? resolveFailureLinks(
            {
              repoId: 'sample',
              repoPath: env.repoPath,
              worktreeJob: env.jobId,
              worktreePath: env.worktreePath,
              worktreeExists: true,
              branch: env.branch,
              baseBranch: 'main',
              filesReady: opts.filesReady,
              filePlaces: opts.filePlaces,
            },
            paths,
          )
        : Promise.resolve(undefined),
  });
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const unauth = await fetch(`${origin}/api/coding/jobs/${env.jobId}/places`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['dates.ts'] }),
    });
    assert.equal(unauth.status, 401);

    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const badId = await fetch(`${origin}/api/coding/jobs/BAD_ID/places`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ paths: ['dates.ts'] }),
    });
    assert.equal(badId.status, 400);

    const badBody = await fetch(`${origin}/api/coding/jobs/${env.jobId}/places`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ paths: 'nope' }),
    });
    assert.equal(badBody.status, 400);

    const missing = await fetch(`${origin}/api/coding/jobs/job-00000000/places`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ paths: ['dates.ts'] }),
    });
    assert.equal(missing.status, 404);

    const ok = await fetch(`${origin}/api/coding/jobs/${env.jobId}/places`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ paths: ['dates.ts', '../outside.ts', 'dup.ts'] }),
    });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { head: string; places: Record<string, { kind: string; path: string }> };
    assert.equal(body.head, env.head);
    assert.equal(body.places['dates.ts']?.kind, 'changes');
    assert.equal(body.places['dates.ts']?.path, 'src/dates.ts');
    assert.equal(body.places['../outside.ts'], undefined);
    assert.equal(body.places['dup.ts'], undefined);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    env.cleanup();
  }
});

test('POST /api/coding/jobs/:id/places accepts candidatePaths with over-long or 200 long paths', async () => {
  const env = setupRepo();
  const store = new Store(':memory:');
  const token = 'f'.repeat(32);
  Object.assign(store, {
    codingJobPlaces: (
      jobId: string,
      paths: readonly string[],
      opts: { filesReady: boolean; filePlaces?: readonly string[] },
    ) =>
      jobId === env.jobId
        ? resolveFailureLinks(
            {
              repoId: 'sample',
              repoPath: env.repoPath,
              worktreeJob: env.jobId,
              worktreePath: env.worktreePath,
              worktreeExists: true,
              branch: env.branch,
              baseBranch: 'main',
              filesReady: opts.filesReady,
              filePlaces: opts.filePlaces,
            },
            paths,
          )
        : Promise.resolve(undefined),
  });
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const overLong = `${'a'.repeat(1025)}.ts:1:1`;
    const withOverLong = candidatePaths([overLong, 'src/dates.ts:48:11']);
    const r1 = await fetch(`${origin}/api/coding/jobs/${env.jobId}/places`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ paths: withOverLong }),
    });
    assert.equal(r1.status, 200);
    const b1 = (await r1.json()) as { places: Record<string, { kind: string; path: string }> };
    assert.equal(b1.places['src/dates.ts']?.kind, 'changes');

    const many = Array.from({ length: 200 }, (_, i) => `p${String(i).padStart(3, '0')}/${'x'.repeat(162)}.ts:1:1`);
    const withMany = candidatePaths(['src/dates.ts:48:11', ...many]);
    const r2 = await fetch(`${origin}/api/coding/jobs/${env.jobId}/places`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ paths: withMany }),
    });
    assert.equal(r2.status, 200);
    const b2 = (await r2.json()) as { places: Record<string, { kind: string; path: string }> };
    assert.equal(b2.places['src/dates.ts']?.kind, 'changes');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.close();
    env.cleanup();
  }
});

test('rejects a bare filename matching root and subfolder while keeping explicit folder paths', async () => {
  const env = setupRepo();
  try {
    mkdirSync(join(env.worktreePath, 'pkg'), { recursive: true });
    mkdirSync(join(env.worktreePath, 'other/pkg'), { recursive: true });
    writeFileSync(join(env.worktreePath, 'index.ts'), 'export const root = 1;\n');
    writeFileSync(join(env.worktreePath, 'pkg/index.ts'), 'export const pkg = 1;\n');
    writeFileSync(join(env.worktreePath, 'other/pkg/index.ts'), 'export const other = 1;\n');
    writeFileSync(join(env.worktreePath, 'unique-root.ts'), 'export const only = 1;\n');
    env.git(env.worktreePath, 'add', 'index.ts', 'pkg/index.ts', 'other/pkg/index.ts', 'unique-root.ts');
    env.git(env.worktreePath, 'commit', '-qm', 'add index files');

    const res = await resolveFailureLinks(
      {
        repoId: 'sample',
        repoPath: env.repoPath,
        worktreeJob: env.jobId,
        worktreePath: env.worktreePath,
        worktreeExists: true,
        branch: env.branch,
        baseBranch: 'main',
        filesReady: true,
        filePlaces: [`project:sample/job-${env.jobId}`],
      },
      [
        'index.ts',
        './index.ts',
        'pkg/index.ts',
        'pkg\\index.ts',
        'other/pkg/index.ts',
        join(env.worktreePath, 'index.ts'),
        'unique-root.ts',
      ],
    );

    assert.equal(res.places['index.ts'], undefined);
    assert.equal(res.places['./index.ts'], undefined);
    assert.equal(res.places['pkg/index.ts']?.kind, 'changes');
    assert.equal(res.places['pkg/index.ts']?.path, 'pkg/index.ts');
    assert.equal(res.places['pkg\\index.ts']?.path, 'pkg/index.ts');
    assert.equal(res.places['other/pkg/index.ts']?.path, 'other/pkg/index.ts');
    assert.equal(res.places[join(env.worktreePath, 'index.ts')]?.path, 'index.ts');
    assert.equal(res.places['unique-root.ts']?.path, 'unique-root.ts');
  } finally {
    env.cleanup();
  }
});

test('jobFailurePlaces prefers run.repoId across projects and refuses another project folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-failure-links-job-'));
  const jobId = 'job-12345678';
  const branch = `coding/${jobId}`;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  const makeProject = (name: string, file: string, extraFile: string) => {
    const repoPath = join(root, name);
    const worktreePath = codingJobWorktree(repoPath, jobId);
    mkdirSync(join(repoPath, 'src'), { recursive: true });
    writeFileSync(join(repoPath, file), 'export const v = 1;\n');
    writeFileSync(join(repoPath, extraFile), 'export const e = 1;\n');
    git(repoPath, 'init', '-q', '-b', 'main');
    git(repoPath, 'remote', 'add', 'origin', `https://github.com/example/${name}.git`);
    git(repoPath, 'add', '.');
    git(repoPath, 'commit', '-qm', 'base');
    mkdirSync(join(root, `${name}.worktrees`), { recursive: true });
    git(repoPath, 'worktree', 'add', '-q', '-b', branch, worktreePath, 'main');
    writeFileSync(join(worktreePath, file), 'export const v = 2;\n');
    git(worktreePath, 'add', file);
    git(worktreePath, 'commit', '-qm', 'job work');
    const head = git(repoPath, 'rev-parse', `refs/heads/${branch}`);
    return { id: name, localPath: repoPath, defaultBranch: 'main', worktreePath, head };
  };

  try {
    const alpha = makeProject('alpha', 'src/alpha.ts', 'src/alpha-keep.ts');
    const beta = makeProject('beta', 'src/beta.ts', 'src/beta-keep.ts');
    const repos = [alpha, beta];
    const options = {
      filesReady: true,
      filePlaces: [`project:alpha/job-${jobId}`, `project:beta/job-${jobId}`],
    };
    const betaRun = { runId: jobId, worktreeJob: jobId, repoId: 'beta', head: beta.head };
    const wanted = ['src/alpha.ts', 'src/beta.ts', 'src/beta-keep.ts'];

    // Both projects have a folder for the same job id: beta's run links beta's files, never alpha's.
    const both = await jobFailurePlaces(repos, betaRun, jobId, wanted, options);
    assert.ok(both);
    assert.equal(both.head, beta.head);
    assert.equal(both.places['src/alpha.ts'], undefined);
    assert.equal(both.places['src/beta.ts']?.kind, 'changes');
    assert.deepEqual(both.places['src/beta-keep.ts'], {
      kind: 'file',
      path: 'src/beta-keep.ts',
      place: `project:beta/job-${jobId}`,
    });

    // When beta's folder is gone while alpha still has one for the same job id, beta's run gets no folder links.
    git(beta.localPath, 'worktree', 'remove', '--force', beta.worktreePath);
    const onlyAlphaFolder = await jobFailurePlaces(repos, betaRun, jobId, wanted, options);
    assert.ok(onlyAlphaFolder);
    assert.equal(onlyAlphaFolder.head, beta.head);
    assert.equal(Object.keys(onlyAlphaFolder.places).length, 0);

    // Once beta's own commit is pushed, it falls back to beta on GitHub (never alpha's folder).
    git(beta.localPath, 'update-ref', `refs/remotes/origin/${branch}`, beta.head);
    const betaPushed = await jobFailurePlaces(repos, betaRun, jobId, ['src/alpha.ts', 'src/beta.ts'], options);
    assert.ok(betaPushed);
    assert.equal(betaPushed.places['src/alpha.ts'], undefined);
    assert.deepEqual(betaPushed.places['src/beta.ts'], {
      kind: 'github',
      path: 'src/beta.ts',
      url: `https://github.com/example/beta/blob/${beta.head}/src/beta.ts`,
    });

    // When the run's project is unknown while another project has the folder, return no links.
    const otherRun = { runId: jobId, worktreeJob: jobId, repoId: 'gamma' };
    const unknownRepo = await jobFailurePlaces([alpha], otherRun, jobId, ['src/alpha.ts'], options);
    assert.equal(unknownRepo, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
