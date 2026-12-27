// @ts-check
// F-216-T04: the job panel's Changes and PR tabs on /coding in Chrome (run `npm run build` first), in English and
// Italian: the changed files with their counts, one opened to its code in four views, a new, a deleted, a binary and a
// too large one, a hidden value; the code editor is asked for only when a file opens; 1440 and 390 px, axe clean.
// Invented files in a real repository; only gh is faked. With JOB_CHANGES_SHOTS=<folder> it keeps a picture of the PR, to
// lay beside docs/design/F-216/job-panel-v2-tabs.png. Explain has its own test, job-changes-explain.browser.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PR_HEAD, at, onJobChanges } from './fixtures/job-changes.mjs';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the job panel shows what a job changed and its PR (${language})`, { timeout: 240000 }, () =>
    onJobChanges(
      language,
      async ({
        W,
        wide,
        views,
        origin,
        li,
        tab,
        file,
        text,
        texts,
        code,
        press,
        shot,
        fits,
        evaluate,
        until,
        network,
        gate,
        store,
      }) => {
        assert.deepEqual(await evaluate(texts(tab)), W.tabs);
        assert.equal(await evaluate(text(`${li} .what`)), 'Sort the reminders by due day');
        assert.equal(
          await evaluate(
            `new Set([...document.querySelectorAll(${JSON.stringify(tab)})].map((b) => b.offsetTop)).size`,
          ),
          1,
          'the tabs stand on one line',
        );

        // Changes: every file with its counts, or why it has none; nothing of the code editor is asked for yet.
        await press(`${tab}:nth-child(2)`);
        await until(`${texts(`${li} .file`)}.length === 7`, 15000);
        // How many values are hidden comes with the job's view.
        await until(`${text(`${li} [data-testid="cj-hidden"]`)} !== ''`, 10000);
        assert.equal(await evaluate(text(`${li} [data-testid="jc-sum"]`)), W.sum);
        assert.deepEqual(await evaluate(texts(`${li} .file`)), W.files);
        await until(`${text(`${li} nerv-job-changes .doc`)}.includes('the soonest first')`, 10000);
        assert.ok((await evaluate(text(`${li} nerv-job-changes`))).includes(W.folder));
        assert.ok((await evaluate(text(`${li} bx-file-tree`))).includes('src'));
        await fits('the list');
        // F-216-T19: on a phone each name has a line of its own, its note and numbers below it.
        if (!wide) {
          const rows = await evaluate(`[...document.querySelectorAll(${JSON.stringify(`${li} .file`)})].map((row) => {
              const box = (s) => row.querySelector(s)?.getBoundingClientRect();
              const path = box('.path');
              return {
                oneLine: path.height < 24,
                wordBelow: !box('.word') || box('.word').top >= path.bottom,
                countsBelow: !box('.counts') || box('.counts').top >= path.bottom,
              };
            })`);
          assert.equal(rows.length, 7);
          for (const row of rows) assert.deepEqual(row, { oneLine: true, wordBelow: true, countsBelow: true });
        }
        // The editor's files are those the build names as such for the service worker (tools/lazy-editor.mjs): a size
        // does not tell them apart, the workspace's own largest script is as large as some of them. Its stylesheet and
        // its icon font go by their names too.
        const { assetGroups } = await (await fetch(origin + '/ngsw.json')).json();
        /** @type {string[]} */
        const editorFiles = assetGroups.find((/** @type {{ name: string }} */ g) => g.name === 'editor').urls;
        const sizes = await Promise.all(
          editorFiles
            .filter((u) => u.endsWith('.js'))
            .map(async (u) => (await (await fetch(origin + u)).arrayBuffer()).byteLength),
        );
        assert.ok(sizes.reduce((sum, size) => sum + size, 0) > 3_000_000, 'the build names the bulk of the editor');
        const ofEditor = (/** @type {string[]} */ urls) =>
          urls.filter(
            (u) => u.startsWith(origin) && (editorFiles.includes(new URL(u).pathname) || /monaco|\.ttf/.test(u)),
          );
        const editor = () => ofEditor(network.map((r) => r.url)).length;
        if (wide) assert.equal(editor(), 0, 'nothing of the editor before a file opens');
        // The service worker fetches the workspace ahead of time, without the editor.
        if (wide) {
          await evaluate(`navigator.serviceWorker.ready.then(() => true)`);
          const kept = `(async () => {
              const urls = [];
              for (const name of await caches.keys()) urls.push(...(await (await caches.open(name)).keys()).map((r) => r.url));
              return urls;
            })()`;
          await until(
            `${kept}.then((urls) => urls.some((u) => u.endsWith('/main.js') || /main-\\w+\\.js$/.test(u)))`,
            30000,
          );
          await new Promise((done) => setTimeout(done, 3000));
          const urls = await evaluate(kept);
          assert.deepEqual(ofEditor(urls), [], 'nothing of the editor ahead of time');
        }

        // A changed file: its two texts beside each other in a wide panel, in one column on the phone.
        const sort = at('src/reminders/sort.ts');
        await press(`${file(sort)} .file`);
        await until(`${code(sort)}.includes('byDueDay')`, 30000);
        if (wide) assert.ok(editor() > 0, 'the editor comes with the first file');
        assert.equal(await evaluate(`${text(file(sort) + ' .bx-code-view-error')}`), '');
        assert.deepEqual(await evaluate(texts(`${file(sort)} [role=tab]`)), views);
        assert.equal(await evaluate(text(`${file(sort)} [role=tab][aria-selected=true]`)), views[0]);
        assert.equal(
          await evaluate(
            `!!document.querySelector(${JSON.stringify(file(sort) + ' .monaco-diff-editor.side-by-side')})`,
          ),
          wide,
        );
        await until(`${code(sort)}.includes('return sorted(all)[0]')`, 10000);
        // The + and − beside changed lines are letters of the editor's own font; without it they are squares.
        await until(`[...document.fonts].some((f) => f.family.includes('codicon') && f.status === 'loaded')`, 10000);
        await fits('a file open');

        // One text alone; the choice holds for the next file that has it.
        await press(`${file(sort)} [role=tab]:nth-child(${views.length - 1})`);
        await until(`${code(sort)}.includes('all;') && !${code(sort)}.includes('byDueDay')`, 10000);
        await press(`${file(sort)} [role=tab]:nth-child(${views.length})`);
        await until(`${code(sort)}.includes('byDueDay') && !${code(sort)}.includes('=> all;')`, 10000);
        await fits('one text');
        const added = at('src/reminders/due-day.ts');
        await press(`${file(added)} .file`);
        await until(`${code(added)}.includes('export const day 11;')`, 10000);
        assert.deepEqual(
          await evaluate(texts(`${file(added)} [role=tab]`)),
          views.filter((v) => v !== W.views[2]),
        );
        assert.equal(await evaluate(text(`${file(added)} [role=tab][aria-selected=true]`)), W.views[3]);
        assert.equal(await evaluate(`document.querySelectorAll('bx-code-view').length`), 1, 'one file at a time');
        const deleted = at('src/reminders/old-order.ts');
        await press(`${file(deleted)} .file`);
        await until(`${code(deleted)}.includes('const old 2;')`, 10000);
        assert.deepEqual(
          await evaluate(texts(`${file(deleted)} [role=tab]`)),
          views.filter((v) => v !== W.views[3]),
        );

        // Files with no text to show say why; a file with a hidden value says that too, and never shows it.
        const png = at('docs/reminders.png');
        await press(`${file(png)} .file`);
        await until(`${text(file(png) + ' .note')} === ${JSON.stringify(W.binary)}`, 10000);
        const lock = at('package-lock.json');
        await press(`${file(lock)} .file`);
        await until(`${text(file(lock) + ' .note')} === ${JSON.stringify(W.large)}`, 10000);
        const service = at('src/reminders/service.ts');
        await press(`${file(service)} .file`);
        await until(`${code(service)}.includes('[redacted]')`, 10000);
        assert.equal(await evaluate(text(`${file(service)} .note`)), W.hidden);
        assert.ok(!(await evaluate('document.documentElement.outerHTML')).includes('ghp_'));

        // The list is read again while a file is on its way, as when the job ends: the file still opens.
        const letGo = {};
        for (const what of /** @type {const} */ (['list', 'file']))
          gate[what] = new Promise((done) => (letGo[what] = () => done(undefined)));
        gate.refuse = true;
        await press(`${file(added)} .file`);
        await until(`${text(file(added) + ' .note')} === ${JSON.stringify(W.unread)}`, 10000);
        gate.refuse = false;
        await press(`${file(sort)} .file`);
        letGo.list();
        await new Promise((done) => setTimeout(done, 500));
        letGo.file();
        await until(`${code(sort)}.includes('byDueDay')`, 10000);

        // The PR: its state, checks and comments in words, then the owner's actions.
        await press(`${tab}:nth-child(3)`);
        await until(`${text(`${li} [data-testid="cj-pr"]`)} === ${JSON.stringify(W.pr)}`, 10000);
        assert.deepEqual(await evaluate(texts(`${li} .checks li`)), W.checks);
        // F-216-T17: a review's state in words, not GitHub's COMMENTED.
        assert.match(
          await evaluate(text(`${li} .comment`)),
          new RegExp(`^reviewer · ${language === 'it' ? 'commento' : 'comment'}: Is a reminder`),
        );
        assert.equal(await evaluate(text(`${li} [data-testid="cj-approve"]`)), W.approve);
        assert.equal(await evaluate(`!!document.querySelector('${li} [data-testid="cj-ask-changes"]')`), true);
        // F-191-T08: the PR's own buttons are in this tab too; one makes the owner's card, bound to the PR's head.
        const buttons = `${li} [data-testid="pr-buttons"][data-pr="9001"]`;
        await until(`${text(`${buttons} [role=status]`)} === ${JSON.stringify(W.prStopped)}`, 10000);
        assert.deepEqual(await evaluate(texts(`${buttons} button`)), W.prButtons);
        if (wide) {
          await press(`${buttons} [data-testid="pr-rerun"] button`);
          await until(`${text(`${buttons} [role=status]`)} === ${JSON.stringify(W.prWaiting)}`, 10000);
          const cards = store.db
            .prepare(
              'SELECT a.tool AS tool, a.args AS args FROM approvals p JOIN actions a ON a.id = p.action_id WHERE p.decision IS NULL',
            )
            .all();
          assert.deepEqual(
            cards.map((c) => [c.tool, JSON.parse(String(c.args))]),
            [['github.rerun_failed', { repo: 'nerv', pr: 9001, head: PR_HEAD }]],
          );
        }
        await fits('the PR');
        await shot('pr');
      },
    ),
  );
}
