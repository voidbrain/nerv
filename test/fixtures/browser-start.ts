import { execFileSync, spawn, type ChildProcessByStdio } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { Readable } from 'node:stream';
import './temp-folder.ts';
import { pipeHolders } from './held-pipes.ts';

interface Started {
  child: ChildProcessByStdio<null, null, Readable>;
  profile: string;
  /** The profile folder is the test's: it stays for the next start. */
  kept: boolean;
  closed: Promise<true>;
}

/**
 * Starts Chrome with a new profile folder and waits for its door. B-631-T03: one that does not open it in time (a busy
 * runner) is ended, with its folder, and one more is started; nothing else is tried again. `before`: arguments ahead of
 * Chrome's own, for a stand-in. The first wait is short: a browser group in CI has 150 s for all its files.
 */
export async function startBrowser(
  program: string,
  {
    before = [],
    waitsMs = [20_000, 45_000],
    url = 'about:blank',
    profile,
  }: { before?: string[]; waitsMs?: [number, number]; url?: string; profile?: string } = {},
): Promise<Started & { endpoint: string }> {
  endLeft();
  for (const [attempt, waitMs] of waitsMs.entries()) {
    const started = launch(program, before, url, profile);
    try {
      const { endpoint, said } = await door(started, waitMs);
      if (endpoint) return { ...started, endpoint };
      if (attempt === 1) throw Error('Chrome startup timeout, twice: ' + said);
    } catch (e) {
      await stopBrowser(started);
      throw e;
    }
    await stopBrowser(started);
    process.stderr.write(`B-631: Chrome did not come up in ${waitMs / 1000} s; starting it once more\n`);
  }
  throw Error('unreachable');
}

/**
 * B-559-T05: a test that is killed cannot end its browser, and one then ran for two days: the clean-up keeps a folder in
 * use. Each browser says which test started it; one whose test is gone is ended here, with its profile folder.
 */
function endLeft(): void {
  let all: string;
  try {
    all = execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return; // no ps here: the test goes on as before
  }
  for (const line of all.split('\n')) {
    const [, pid, owner, profile] =
      /^\s*(\d+) .*--nerv-test=(\d+) --user-data-dir=(\S*nerv-eval-browser-\w+)(?:\s|$)/.exec(line) ?? [];
    if (!pid || !owner || !profile || isAlive(Number(owner))) continue;
    try {
      process.kill(Number(pid), 'SIGKILL');
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // another test ended it first
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function launch(program: string, before: string[], url: string, own?: string): Started {
  const profile = own ?? mkdtempSync(join(tmpdir(), 'nerv-eval-browser-'));
  const child = spawn(
    program,
    [
      ...before,
      '--headless',
      '--use-mock-keychain',
      '--password-store=basic',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=MacAppCodeSignClone',
      // F-265-T05: Chrome gives a hidden page's process a low priority; on a busy machine it then took 13 s for each step.
      '--disable-renderer-backgrounding',
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      '--remote-debugging-port=0',
      `--nerv-test=${process.pid}`,
      `--user-data-dir=${profile}`,
      url,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  return { child, profile, kept: own !== undefined, closed: new Promise((done) => child.once('close', () => done(true))) };
}

/** The address Chrome prints, or none when the time is over; with the end of what it said. It fails when Chrome ends. */
function door({ child, closed }: Started, waitMs: number): Promise<{ endpoint?: string; said: string }> {
  return new Promise((done, fail) => {
    let said = '';
    const timer = setTimeout(() => done({ said }), waitMs);
    child.once('error', (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      // Its last words can come just after its end.
      const end = () => fail(Error(`Chrome exited: ${String(code)}: ${said}`));
      const late = setTimeout(end, 1000);
      void closed.then(() => {
        clearTimeout(late);
        end();
      });
    });
    child.stderr.on('data', (part: Buffer) => {
      said = (said + String(part)).slice(-2000);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(said);
      if (!match) return;
      clearTimeout(timer);
      done({ endpoint: match[1], said });
    });
  });
}

/** Ends this Chrome, and only this one, and removes its profile folder. */
export async function stopBrowser({ child, profile, kept, closed }: Started): Promise<void> {
  if (child.pid && child.exitCode === null && child.signalCode === null)
    await new Promise<void>((done) => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.once('exit', () => {
        clearTimeout(timer);
        done();
      });
      child.kill();
    });
  // B-606: Chrome's own processes hold this pipe a little longer than Chrome, mostly under 0.6 s. One that still does
  // after 3 s is named, and the test does not wait for it.
  let late: NodeJS.Timeout | undefined;
  const gone = await Promise.race([
    closed,
    new Promise<false>((done) => {
      late = setTimeout(() => done(false), 3000);
    }),
  ]);
  clearTimeout(late);
  if (!gone) {
    const handle = (child.stderr as unknown as { _handle?: { fd?: number } })._handle;
    const file = relative(process.cwd(), process.argv[1] ?? 'unknown file');
    const holders = [pipeHolders([handle?.fd ?? -1]).join(', ')].filter(Boolean).map((x) => ': ' + x);
    process.stderr.write(`B-606: ${file}: a process outlived Chrome and holds its stderr${holders.join('')}\n`);
  }
  child.stderr.destroy();
  if (!kept) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
