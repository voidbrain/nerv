// B-555-T01: `nerv update` and the updater of 04:00 stop NERV themselves. Every end after that stop where nothing was
// changed starts NERV again; an uncertain end does not. Stand-in service, git and home only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serviceFixture } from './mac-service-fixture.ts';
import { INSTALLED, movedHost, NEXT, supported as macOnly } from './moved-service-fixture.ts';
import { executeManualUpdate, type ManualUpdateDeps, type ManualUpdateResult } from '../src/manual-update.ts';
import { applyService, command, CommandUnfinished, journal, planService } from '../src/node-lifecycle-execution.ts';
import { STANDBY_DB_FILE } from '../src/coordinator-relocation.ts';
import { NODE_FLAGS } from '../src/process-client.ts';
import { lifecycleNode, renderService } from '../src/service.ts';
import { outsideUpdaterDeps } from '../src/nerv-update.ts';
import { noticeStopped } from '../src/updater-notice.ts';
import { UPDATER_RESULT } from '../src/updater-result.ts';
import { readUpdaterStatus } from '../src/updater-status.ts';
import type { UpdateAvailability } from '../src/update-availability.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const STARTED_AGAIN = 'The service was stopped for the update, then started again on the current revision.';

async function runningService() {
  const f = serviceFixture();
  const install = await planService(f.host, 'install');
  await applyService(f.host, install, install.digest);
  f.calls.length = 0;
  const update = (deps: Partial<ManualUpdateDeps> = {}) =>
    executeManualUpdate(
      {
        resolveUpdate: async () =>
          ({ status: 'update-available', channel: 'main', availableRevision: NEXT }) as unknown as UpdateAvailability,
        lifecycleHost: () => f.host,
        stopFirst: true,
        ...deps,
      },
      { revision: NEXT },
    );
  const runs = async () => (await f.host.inspect()).runtime === 'owned';
  return { f, update, runs };
}
const refuseTrial = (f: ReturnType<typeof serviceFixture>) =>
  f.setReader(() => {
    throw Error('Neutral reader failure');
  });

test(
  'B-555-T01: the trial on a copy of the data refuses: NERV starts again on the revision it had',
  supported,
  async () => {
    const { f, update, runs } = await runningService();
    try {
      refuseTrial(f);
      const result = await update();
      assert.equal(result.outcome, 'refused', JSON.stringify(result));
      assert.equal(result.receipt?.state, 'refused', 'the refused update stays in the result');
      assert.ok(result.reasons.length);
      assert.equal(result.recovery[0], STARTED_AGAIN);
      assert.ok(await runs(), 'NERV runs');
      assert.deepEqual(f.calls, ['unregister', 'fetch', 'register']);
      assert.equal(readFileSync(f.revision, 'utf8'), INSTALLED);
    } finally {
      f.close();
    }
  },
);

test('B-555-T01: the plan after the stop cannot be made: NERV starts again', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    const result = await update({
      plan: async (host, action, revision) => {
        if (action === 'update' && f.calls.includes('unregister')) throw Error('Neutral inspection failure');
        return planService(host, action, revision);
      },
    });
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    assert.deepEqual(result.reasons, ['Neutral inspection failure']);
    assert.equal(result.recovery[0], STARTED_AGAIN);
    assert.ok(await runs(), 'NERV runs');
  } finally {
    f.close();
  }
});

test('B-555-T01: an update refused before it was accepted changed nothing: NERV starts again', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    const result = await update({
      applyPlan: async (host, plan, confirm) => {
        // The evidence changes between the plan and its use, so applyService refuses before it writes a receipt.
        if (plan.action !== 'update') return applyService(host, plan, confirm);
        f.controls.pending = true;
        try {
          return await applyService(host, plan, confirm);
        } finally {
          f.controls.pending = false;
        }
      },
    });
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    assert.match(result.reasons.join(' '), /evidence changed/);
    assert.equal(result.recovery[0], STARTED_AGAIN);
    assert.ok(await runs(), 'NERV runs');
  } finally {
    f.close();
  }
});

test('B-555-T01: NERV does not start again: the result is uncertain and says what to run', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    refuseTrial(f);
    f.setBeforeCommand((step) => {
      if (step === 'register') throw Error('Neutral start failure');
    });
    const result = await update();
    assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
    assert.match(result.reasons.join('\n'), /Neutral start failure/);
    assert.ok(result.reasons.length >= 2, 'why the update was refused stays too');
    assert.match(result.recovery[0]!, /NERV is stopped/);
    assert.match(result.recovery.join('\n'), /nerv service start/);
    assert.doesNotMatch(result.recovery.join('\n'), /unchanged|then started again/);
    assert.equal(await runs(), false);
  } finally {
    f.close();
  }
});

test('B-555-T01: an uncertain update is never followed by a start: the owner recovers it', supported, async () => {
  for (const failing of ['dependencies', 'build']) {
    const { f, update, runs } = await runningService();
    try {
      f.setBeforeCommand((step) => {
        if (step === failing) throw Error('Neutral failure');
      });
      const result = await update();
      assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
      assert.equal(result.receipt?.state, 'uncertain');
      assert.ok(!f.calls.includes('register'), failing);
      assert.match(result.recovery[0]!, /^NERV is stopped/, 'the first line says so');
      assert.ok(result.recovery.length > 1, 'then how to recover');
      assert.equal(await runs(), false);
    } finally {
      f.close();
    }
  }
});

test('B-555-T01: a service that was already stopped stays stopped after a refused update', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    const stop = await planService(f.host, 'stop');
    await applyService(f.host, stop, stop.digest);
    refuseTrial(f);
    const result = await update();
    assert.equal(result.outcome, 'refused');
    assert.match(result.recovery[0]!, /unchanged/);
    assert.equal(await runs(), false);
  } finally {
    f.close();
  }
});

test('B-555-T01: NERV was started but not confirmed: the result never says that it is stopped', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    refuseTrial(f);
    f.setHealth(() => ({
      ok: false,
      checkedAt: new Date().toISOString(),
      commit: null,
      baseId: null,
      database: null,
      nervous: false,
      brain: false,
      failures: ['Neutral slow start'],
      waitedMs: 0,
    }));
    const result = await update();
    assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
    assert.ok(await runs());
    assert.match(result.reasons.join('\n'), /Neutral slow start/);
    assert.match(result.recovery[0]!, /NERV may be running/);
    assert.doesNotMatch(result.recovery.join('\n'), /NERV is stopped/);
    // The start's claim is held, so a start would be refused until it is released.
    assert.doesNotMatch(result.recovery.join('\n'), /^Start it with/m);
    assert.match(result.recovery.at(-1)!, /release.*first.*nerv service start/);
  } finally {
    f.close();
  }
});

test(
  'B-555-T01: the start is refused and no claim is held: nerv service start is the next step',
  supported,
  async () => {
    const { f, update, runs } = await runningService();
    try {
      refuseTrial(f);
      const result = await update({
        plan: async (host, action, revision) => {
          const plan = await planService(host, action, revision);
          return action === 'start' ? { ...plan, blockers: ['Neutral blocker'] } : plan;
        },
      });
      assert.equal(result.outcome, 'uncertain');
      assert.equal(await runs(), false);
      assert.match(result.recovery[0]!, /NERV is stopped/);
      assert.match(result.recovery.at(-1)!, /^Start it with nerv service start/);
    } finally {
      f.close();
    }
  },
);

test('B-555-T01: the owner stopped NERV just before the updater would: it stays stopped', supported, async () => {
  const { f, update, runs } = await runningService();
  try {
    refuseTrial(f);
    let plans = 0;
    const result = await update({
      plan: async (host, action, revision) => {
        const plan = await planService(host, action, revision);
        if (++plans === 1) f.setManager(false);
        return plan;
      },
    });
    assert.equal(result.outcome, 'refused', JSON.stringify(result));
    assert.doesNotMatch(result.recovery.join('\n'), /started again/);
    assert.equal(await runs(), false);
  } finally {
    f.close();
  }
});

test(
  'B-555-T02: a failure before the installed code changes proves that nothing changed: NERV starts again',
  supported,
  async () => {
    for (const failing of ['backup', 'fetch', 'trial', 'checkout'] as const) {
      const { f, update, runs } = await runningService();
      try {
        let backup = '';
        const take = f.host.backup;
        f.host.backup = async (dest) => {
          backup = dest;
          if (failing !== 'backup') return take(dest);
          writeFileSync(join(dest, 'database.sqlite'), 'half a copy');
          throw Error('Neutral failure: no space left');
        };
        if (failing === 'trial')
          f.host.rehearse = async () => {
            throw Error('Neutral failure');
          };
        f.setBeforeCommand((step) => {
          if (step === failing) throw Error('Neutral failure');
        });
        const result = await update();
        assert.equal(result.outcome, 'refused', `${failing}: ${JSON.stringify(result)}`);
        assert.match(result.reasons.join(' '), /Neutral failure/);
        assert.equal(result.receipt?.state, 'refused');
        assert.equal(result.recovery[0], STARTED_AGAIN);
        assert.ok(await runs(), failing);
        assert.equal(readFileSync(f.revision, 'utf8'), INSTALLED);
        assert.equal(existsSync(backup), failing !== 'backup', 'only an unfinished backup is removed');
        // The claim is released: the same update can be tried again.
        f.host.backup = take;
        assert.ok(!(await planService(f.host, 'stop')).blockers.length);
      } finally {
        f.close();
      }
    }
  },
);

test('B-555-T02: NERV stays stopped when it cannot prove that nothing changed', supported, async () => {
  for (const fault of ['checkout moved', 'checkout unfinished', 'source changed', 'data changed'] as const) {
    const { f, update, runs } = await runningService();
    try {
      f.setBeforeCommand((step) => {
        if (fault === 'source changed' && step === 'fetch') f.controls.clean = false;
        if (fault === 'data changed' && step === 'fetch') {
          const db = new DatabaseSync(f.data);
          db.exec('PRAGMA user_version=6');
          db.close();
          throw Error('Neutral failure');
        }
        if (step !== 'checkout') return;
        if (fault === 'checkout moved') writeFileSync(f.revision, NEXT);
        // The command was given up on and may still be writing.
        if (fault === 'checkout unfinished') throw new CommandUnfinished('Neutral timeout');
        throw Error('Neutral failure');
      });
      const result = await update();
      assert.equal(result.outcome, 'uncertain', `${fault}: ${JSON.stringify(result)}`);
      assert.match(result.recovery[0]!, /^NERV is stopped/);
      assert.equal(result.stopped, true);
      assert.equal(await runs(), false, fault);
    } finally {
      f.close();
    }
  }
});

test(
  'B-555-T02: the stop of the update does not finish: NERV is called stopped only when it has left',
  supported,
  async () => {
    for (const fault of ['no answer, gone', 'a process stays', 'still there'] as const) {
      const { f, update, runs } = await runningService();
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try {
        if (fault === 'a process stays') f.setPids([child.pid!]);
        f.setBeforeCommand((step) => {
          if (step !== 'unregister' || fault === 'a process stays') return;
          if (fault === 'no answer, gone') f.setManager(false);
          throw new CommandUnfinished('Neutral timeout');
        });
        const result = await update();
        assert.equal(result.outcome, 'uncertain', `${fault}: ${JSON.stringify(result)}`);
        assert.match(result.recovery.join('\n'), /--release-stop/);
        const gone = fault !== 'still there';
        assert.equal(await runs(), !gone);
        assert.equal(result.stopped, gone ? true : undefined, fault);
        assert.equal(/^NERV is stopped/.test(result.recovery[0]!), gone, fault);
      } finally {
        child.kill();
        f.close();
      }
    }
  },
);

test('B-555-T02: refused before the stop: NERV is said to run only when it does', supported, async () => {
  for (const running of [true, false]) {
    const { f, update } = await runningService();
    try {
      if (!running) f.setManager(false);
      const result = await update({ shortOfSpace: () => 'Neutral: the disk is full.' });
      assert.equal(result.outcome, 'refused');
      assert.match(result.recovery[0]!, /^Nothing was stopped/);
      assert.equal(/NERV keeps running/.test(result.recovery[0]!), running);
    } finally {
      f.close();
    }
  }
});

test('B-555-T02: a command that is given up on says so by its class', supported, async () => {
  await assert.rejects(
    command(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], undefined, 50),
    CommandUnfinished,
  );
});

test(
  'B-555-T02: too little free space refuses before anything is stopped and says how much is missing',
  supported,
  async () => {
    const { f, runs } = await runningService();
    try {
      mkdirSync(join(f.host.context.source, 'node_modules/neutral'), { recursive: true });
      writeFileSync(join(f.host.context.source, 'node_modules/neutral/index.js'), Buffer.alloc(3 * 1024 ** 2));
      const update = (freeGB: () => number) =>
        executeManualUpdate(
          {
            ...outsideUpdaterDeps({ host: f.host, git: async () => ({ status: 0, out: '', err: '' }), freeGB }),
            resolveUpdate: async () =>
              ({
                status: 'update-available',
                channel: 'main',
                availableRevision: NEXT,
              }) as unknown as UpdateAvailability,
          },
          { revision: NEXT },
        );
      const short = await update(() => 0.25);
      assert.equal(short.outcome, 'refused');
      assert.match(
        short.reasons.join(' '),
        /needs about 1\.0 GB of free disk space; 0\.3 GB is free, 0\.8 GB is missing/,
      );
      assert.match(short.recovery.join(' '), /Nothing was stopped/);
      assert.ok(await runs());
      assert.deepEqual(f.calls, []);
      // The size cannot be read: the update is not held back by the check.
      const unread = await update(() => {
        throw Error('Neutral');
      });
      assert.equal(unread.outcome, 'completed', JSON.stringify(unread));
    } finally {
      f.close();
    }
  },
);

test(
  'B-555-T02: another operation took the service: the next step is to look at it, not a release that is not there',
  supported,
  async () => {
    const { f, update } = await runningService();
    try {
      refuseTrial(f);
      const result = await update({
        plan: async (host, action, revision) => {
          const plan = await planService(host, action, revision);
          if (action === 'start') {
            const db = journal(f.host.context, true)!;
            db.prepare('INSERT INTO resource VALUES(1,?,?,?,?)').run('e'.repeat(64), 99, 'neutral', process.pid);
            db.close();
            return { ...plan, blockers: ['Neutral blocker'] };
          }
          return plan;
        },
      });
      assert.equal(result.outcome, 'uncertain');
      assert.doesNotMatch(result.recovery.join('\n'), /as above/);
      assert.match(result.recovery.at(-1)!, /nerv nodes lifecycle-inspect --action start/);
    } finally {
      f.close();
    }
  },
);

test('B-555-T02: the notice that NERV is stopped goes to the linked chat only, says where, and never fails the update', async () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'nerv-b555-'));
  try {
    const sent: { chatId: number; text: string }[] = [];
    const send = async (chatId: number, text: string) => void sent.push({ chatId, text });
    const stopped = { outcome: 'uncertain', revision: NEXT, stopped: true } as unknown as ManualUpdateResult;
    writeFileSync(join(home, 'config.json'), JSON.stringify({ base: { id: 'BASE-01', name: 'Neutral' } }));
    await noticeStopped(home, stopped, send);
    assert.equal(sent.length, 0, 'no chat is linked');
    for (const [language, words] of [
      ['en', /NERV is stopped on BASE-01/],
      ['it', /NERV è fermo su BASE-01/],
    ] as const) {
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ base: { id: 'BASE-01', name: 'Neutral' }, language, telegram: { chatId: 4242 } }),
      );
      await noticeStopped(home, stopped, send);
      assert.equal(sent.at(-1)!.chatId, 4242);
      assert.match(sent.at(-1)!.text, words);
    }
    await noticeStopped(home, { ...stopped, stopped: undefined } as unknown as ManualUpdateResult, send);
    assert.equal(sent.length, 2, 'nothing when NERV runs or is not known to be stopped');
    await noticeStopped(home, stopped, async () => {
      throw Error('Neutral network failure');
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-555-T02: a standby base never calls the Bot API, not even to say that it is stopped', supported, async () => {
  const f = serviceFixture();
  try {
    const home = f.host.context.home;
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({ base: { id: 'BASE-01', name: 'Neutral' }, telegram: { chatId: 4242 } }),
    );
    let sent = 0;
    const send = async () => void sent++;
    const stopped = { outcome: 'uncertain', revision: NEXT, stopped: true } as unknown as ManualUpdateResult;
    writeFileSync(join(home, STANDBY_DB_FILE), '');
    await noticeStopped(home, stopped, send);
    assert.equal(sent, 0);
    rmSync(join(home, STANDBY_DB_FILE));
    await noticeStopped(home, stopped, send);
    assert.equal(sent, 1);
  } finally {
    f.close();
  }
});

test(
  'B-555-T03: unfinished stop with manager gone and a NERV process alive says NERV may be off, not stopped',
  supported,
  async () => {
    const { f, update, runs } = await runningService();
    try {
      const inspect = f.host.inspect;
      f.host.inspect = async () => {
        const seen = await inspect();
        return seen.registration === 'absent' ? { ...seen, runtime: 'unknown', pids: [7000001] } : seen;
      };
      f.setBeforeCommand((step) => {
        if (step !== 'unregister') return;
        f.setManager(false);
        throw new CommandUnfinished('Neutral timeout');
      });
      const result = await update();
      assert.equal(result.outcome, 'uncertain', JSON.stringify(result));
      assert.equal(await runs(), false);
      assert.equal(result.stopped, undefined);
      assert.equal(result.stopAlive, true);
      assert.match(
        result.recovery[0]!,
        /NERV may be off: the update's stop did not finish and one of NERV's own processes is still running\./,
      );
      assert.doesNotMatch(result.recovery.join('\n'), /NERV is stopped/);
      assert.match(result.recovery.join('\n'), /--release-stop/);
    } finally {
      f.close();
    }
  },
);

test(
  'B-555-T03: other unknown-runtime endings do not send the unfinished-stop notice or change their words',
  supported,
  async () => {
    for (const fault of ['stop, no pids', 'stop, still registered', 'update after stop'] as const) {
      const { f, update } = await runningService();
      try {
        const inspect = f.host.inspect;
        let unknown = false;
        f.host.inspect = async () => {
          const seen = await inspect();
          if (!unknown) return seen;
          return { ...seen, runtime: 'unknown', pids: fault === 'stop, no pids' ? [] : [7000001] };
        };
        f.setBeforeCommand((step) => {
          if (fault === 'update after stop') {
            if (step !== 'dependencies') return;
            unknown = true;
            throw Error('Neutral failure');
          }
          if (step !== 'unregister') return;
          if (fault === 'stop, no pids') f.setManager(false);
          unknown = true;
          throw new CommandUnfinished('Neutral timeout');
        });
        const result = await update();
        assert.equal(result.outcome, 'uncertain', `${fault}: ${JSON.stringify(result)}`);
        assert.equal(result.stopped, undefined, fault);
        assert.equal(result.stopAlive, undefined, fault);
        assert.doesNotMatch(result.recovery.join('\n'), /NERV may be off|NERV is stopped/, fault);
      } finally {
        f.close();
      }
    }
  },
);

test(
  'B-555-T03: unfinished-stop notice goes to the linked chat in both languages, never stopped',
  supported,
  async () => {
    const f = serviceFixture();
    try {
      const { home } = f.host.context;
      const sent: { chatId: number; text: string }[] = [];
      const send = async (chatId: number, text: string) => void sent.push({ chatId, text });
      const alive = { outcome: 'uncertain', revision: NEXT, stopAlive: true } as unknown as ManualUpdateResult;
      writeFileSync(join(home, 'config.json'), JSON.stringify({ base: { id: 'BASE-01', name: 'Neutral' } }));
      await noticeStopped(home, alive, send);
      assert.equal(sent.length, 0, 'no chat is linked');
      for (const [language, wanted, forbidden] of [
        [
          'en',
          /⚠️ NERV may be off on BASE-01: the update's stop did not finish, and one of NERV's own processes is still running\./,
          /NERV is stopped/i,
        ],
        [
          'it',
          /⚠️ NERV potrebbe essere spento su BASE-01: l’arresto per l’aggiornamento non è finito e uno dei processi di NERV è ancora in esecuzione\./,
          /NERV è fermo/i,
        ],
      ] as const) {
        writeFileSync(
          join(home, 'config.json'),
          JSON.stringify({ base: { id: 'BASE-01', name: 'Neutral' }, language, telegram: { chatId: 4242 } }),
        );
        await noticeStopped(home, alive, send);
        assert.equal(sent.at(-1)!.chatId, 4242);
        assert.match(sent.at(-1)!.text, wanted);
        assert.doesNotMatch(sent.at(-1)!.text, forbidden);
      }
      writeFileSync(join(home, STANDBY_DB_FILE), '');
      await noticeStopped(home, alive, send);
      assert.equal(sent.length, 2, 'a standby base stays silent');
      rmSync(join(home, STANDBY_DB_FILE));
      await noticeStopped(home, alive, async () => {
        throw Error('Neutral network failure');
      });
    } finally {
      f.close();
    }
  },
);

/**
 * The commands NERV itself runs: `nodes self-update` is what the service starts at 04:00 and for Update now. launchctl,
 * ps and git are stand-ins on PATH, and the sandbox refuses the real launchctl, so the machine's own NERV is out of reach.
 */
for (const [args, mode, unwritable] of [
  [['nodes', 'self-update', '--revision', NEXT], 'starts', false],
  [['update'], 'starts', false],
  [['nodes', 'self-update', '--revision', NEXT], 'stopped', false],
  [['nodes', 'self-update', '--revision', NEXT], 'stopped', true],
  [['update'], 'stopped', true],
  [['nodes', 'self-update', '--revision', NEXT], 'stop-alive', false],
  [['update'], 'stop-alive', false],
] as const) {
  const what =
    mode === 'stop-alive'
      ? 'tells the phone when the stop did not finish and a NERV process stays alive'
      : mode === 'starts'
        ? 'leaves NERV running when the trial refuses'
        : 'tells the phone when NERV does not start again';
  const prefix = mode === 'stop-alive' ? 'B-555-T03' : 'B-555-T01';
  const note = unwritable ? ', also when its result cannot be written' : '';
  test(`${prefix} the join: nerv ${args.slice(0, 2).join(' ')} ${what}${note}`, macOnly, async () => {
    const m = await movedHost();
    const { f, c } = m;
    try {
      const bin = join(f.directory, 'bin'),
        registered = join(f.directory, 'registered'),
        log = join(f.directory, 'calls.txt'),
        node = lifecycleNode(f.definition);
      writeFileSync(f.definition, renderService('darwin', c.home, c.source, node), { mode: 0o600 });
      writeFileSync(registered, '');
      mkdirSync(bin);
      mkdirSync(join(f.directory, 'empty'));
      const manager = [
        `path = ${f.definition}`,
        `program = ${node}`,
        `working directory = ${c.source}`,
        'arguments = {',
        ...[node, ...NODE_FLAGS, join(c.source, 'src/cli.ts'), 'serve'].map((s) => `  ${s}`),
        '}',
        'environment = {',
        `  NERV_HOME => ${c.home}`,
        '}',
        'pid = 7000001',
      ].join('\n');
      writeFileSync(join(f.directory, 'manager.txt'), manager);
      const serve = [node, ...NODE_FLAGS, join(c.source, 'src/cli.ts'), 'serve'].join(' ');
      const stand = (name: string, body: string) =>
        writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`, { mode: 0o755 });
      stand(
        'launchctl',
        `case "$1" in
  print) case "$2" in
    */io.nerv.agent) if [ -e '${registered}' ]; then cat '${join(f.directory, 'manager.txt')}'; else echo 'Could not find service' >&2; exit 113; fi;;
    */io.nodo.agent) echo 'Could not find service' >&2; exit 113;;
    *) echo 'Neutral GUI session';;
  esac;;
  bootstrap) ${mode === 'starts' ? `touch '${registered}'` : 'exit 5'};;
  bootout) rm -f '${registered}'${mode === 'stop-alive' ? '; exit 5' : ''};;
  *) exit 64;;
esac`,
      );
      const psLine =
        mode === 'stop-alive'
          ? `echo '7000001 1 node ${serve}'`
          : `if [ -e '${registered}' ]; then echo '7000001 1 node ${serve}'; fi`;
      stand(
        'ps',
        `case "$*" in
  -axo*) ${psLine};;
  *pgid*) echo 1;;
  *) echo 'Mon Jan  5 09:00:00 2026 neutral process';;
esac`,
      );
      stand(
        'git',
        `if [ "$1" = -C ]; then shift 2; fi
case "$1" in
  rev-parse) echo ${INSTALLED};;
  remote) echo https://github.com/voidbrain/nerv.git;;
  ls-remote) printf '${NEXT}\\trefs/heads/main\\n';;
  rev-list) echo 1;;
  merge-base) if [ "$4" = HEAD ] || [ "$3" = ${NEXT} ]; then exit 1; fi;;
  diff) printf 'README.md\\0';;
  cat-file) echo commit;;
  archive) exec /usr/bin/tar -cf "$4" -C '${join(f.directory, 'empty')}' .;;
esac`,
      );
      await m.serveDoctor(INSTALLED, (_req, res) => {
        if (!existsSync(registered)) return void res.destroy();
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            base: { id: 'BASE-01' },
            build: { commit: INSTALLED },
            database: { quick_check: 'ok' },
            processes: { nervous: 7000001, brain: 1, brainAlive: true },
            models: {},
          }),
        );
      });
      if (unwritable) mkdirSync(join(c.home, `${UPDATER_RESULT}.tmp`));
      const told: { path: string; body: string }[] = [];
      const telegram = createServer((req, res) => {
        let body = '';
        req.on('data', (d: Buffer) => (body += d));
        req.on('end', () => {
          told.push({ path: req.url ?? '', body });
          res.setHeader('content-type', 'application/json');
          res.end('{"ok":true,"result":{"message_id":1}}');
        });
      });
      await new Promise<void>((r) => telegram.listen(0, '127.0.0.1', r));
      const config = JSON.parse(readFileSync(join(c.home, 'config.json'), 'utf8')) as object;
      writeFileSync(join(c.home, 'config.json'), JSON.stringify({ ...config, telegram: { chatId: 4242 } }));
      writeFileSync(join(c.home, 'telegram-token'), `12345:${'n'.repeat(35)}`, { mode: 0o600 });
      const child = spawn(
        '/usr/bin/sandbox-exec',
        [
          '-p',
          '(version 1)(allow default)(deny process-exec (literal "/bin/launchctl"))',
          process.execPath,
          new URL('../src/cli.ts', import.meta.url).pathname,
          ...args,
        ],
        {
          env: {
            NERV_TELEGRAM_API: `http://127.0.0.1:${(telegram.address() as { port: number }).port}`,
            HOME: f.directory,
            NERV_HOME: c.home,
            NERV_INSTALL: c.source,
            PATH: `${bin}:/usr/bin:/bin`,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          cwd: dirname(bin),
        },
      );
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d));
      child.stderr.on('data', (d: Buffer) => (out += d));
      await new Promise((r) => child.once('close', r));
      telegram.closeAllConnections();
      await new Promise<void>((r) => telegram.close(() => r()));
      const calls = readFileSync(log, 'utf8');
      assert.match(calls, /launchctl bootout/, out);
      if (mode === 'stop-alive') {
        assert.equal(existsSync(registered), false);
        assert.doesNotMatch(calls, /launchctl bootstrap/, out);
        assert.equal(told.length, 1, out);
        assert.match(told[0]!.path, /\/sendMessage$/);
        assert.match(
          told[0]!.body,
          /NERV may be off on BASE-01: the update's stop did not finish, and one of NERV's own processes is still running\./,
        );
        assert.doesNotMatch(told[0]!.body, /NERV is stopped/);
        assert.match(
          out,
          /NERV may be off: the update's stop did not finish and one of NERV's own processes is still running\./,
        );
        assert.doesNotMatch(out, /NERV is stopped/);
        assert.doesNotMatch(out, /12345:n/, 'the token is never printed');
        return;
      }
      assert.match(calls, /git archive|archive --format=tar/, out);
      if (mode !== 'starts') {
        assert.equal(existsSync(registered), false);
        assert.equal(told.length, 1, out);
        assert.match(told[0]!.path, /\/sendMessage$/);
        assert.match(told[0]!.body, /NERV is stopped on BASE-01/);
        assert.doesNotMatch(out, /12345:n/, 'the token is never printed');
        return;
      }
      assert.deepEqual(told, []);
      assert.ok(existsSync(registered), `NERV was left stopped:\n${out}`);
      assert.ok(calls.lastIndexOf('launchctl bootstrap') > calls.indexOf('launchctl bootout'));
      assert.ok(out.includes(STARTED_AGAIN), out);
      assert.equal(readUpdaterStatus(c.home)?.state === 'running', false);
    } finally {
      await m.close();
    }
  });
}
