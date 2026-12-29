// F-258-T07, review of #3055: what NERV runs for a job reaches nothing beside it, and is over when NERV goes on.
// Invented names only; no packet leaves this machine: 192.0.2.1 and 2001:db8::1 are addresses for documentation.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { runForJob } from '../src/job-sandbox.ts';

const seatbelt = {
  skip: process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec') ? false : 'macOS sandbox-exec',
};
const roots: string[] = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
const folder = () => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-sandbox-')));
  roots.push(path);
  return path;
};
const never = new AbortController().signal;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Runs a script (Node, CommonJS) as NERV runs a job's. */
const run = (dir: string, body: string, more: Partial<Parameters<typeof runForJob>[2]> = {}) => {
  writeFileSync(join(dir, 'script.cjs'), body);
  return runForJob(dir, ['node', 'script.cjs'], { signal: never, limitMs: 30_000, ...more });
};

describe('F-258-T07 what a script of a job reaches', seatbelt, () => {
  it('no address outside this machine, over TCP or UDP; its own server on loopback answers', async () => {
    const { output } = await run(
      folder(),
      `const net=require('net'),d=require('dgram');
const tcp=(host,port)=>new Promise(r=>{const c=net.connect({host,port});c.on('connect',()=>r('open'));c.on('error',e=>r(e.code));setTimeout(()=>r('no answer'),2000)});
const udp=(type,host)=>new Promise(r=>{const c=d.createSocket(type);c.on('error',e=>r(e.code));c.send('x',9,host,e=>r(e?e.code:'sent'))});
(async()=>{console.log('tcp',await tcp('192.0.2.1',80),await tcp('2001:db8::1',80));
console.log('udp',await udp('udp4','192.0.2.1'),await udp('udp6','2001:db8::1'));
const s=net.createServer(c=>c.end()).listen(0,'127.0.0.1',async()=>{console.log('own',await tcp('127.0.0.1',s.address().port));process.exit()})})()`,
    );
    assert.deepEqual(output.trim().split('\n'), ['tcp EPERM EPERM', 'udp EPERM EPERM', 'own open']);
  });

  it("no setting, clipboard or background job of this Mac's user; node still finds the user's name", async () => {
    const domain = `invalid.nerv.probe-${process.pid}`;
    const label = `${domain}.job`;
    // A clipboard of its own that programs do not use: the owner's is not touched.
    const clip = (tool: string, input?: string) =>
      execFileSync(tool, ['-pboard', 'ruler'], { encoding: 'utf8', ...(input === undefined ? {} : { input }) });
    const before = clip('/usr/bin/pbpaste');
    try {
      clip('/usr/bin/pbcopy', 'invented words');
      assert.equal(clip('/usr/bin/pbpaste'), 'invented words');
      const { output } = await run(
        folder(),
        `const c=require('child_process');const t=(n,f,...a)=>{const r=c.spawnSync(f,a,{encoding:'utf8'});console.log(n,r.status===0&&(n!=='clip'||r.stdout!==''))};
t('setting','/usr/bin/defaults','write','${domain}','key','value');t('clip','/usr/bin/pbpaste','-pboard','ruler');
t('job','/bin/launchctl','submit','-l','${label}','--','/usr/bin/true');console.log('name',!!require('os').userInfo().username)`,
      );
      assert.deepEqual(output.trim().split('\n'), ['setting false', 'clip false', 'job false', 'name true']);
      assert.notEqual(spawnSync('/usr/bin/defaults', ['read', domain]).status, 0);
    } finally {
      clip('/usr/bin/pbcopy', before);
      spawnSync('/usr/bin/defaults', ['delete', domain]);
      spawnSync('/bin/launchctl', ['remove', label]);
    }
  });
});

describe('F-258-T07 a run is over when NERV goes on', seatbelt, () => {
  /** Starts a program with no parent, group, folder or environment of the run, which writes on. */
  const LEAVES = `const c=require('child_process'),p=require('path');
const writes="const f=require('fs');f.writeFileSync('"+process.cwd()+"/pid',String(process.pid));setInterval(()=>f.appendFileSync('"+process.cwd()+"/ticks','x'),10)";
const apart={detached:true,stdio:'ignore',cwd:'/',env:{}};
const starts="require('child_process').spawn(process.execPath,['-e',"+JSON.stringify(writes)+"],"+JSON.stringify(apart)+").unref()";
c.spawn(process.execPath,['-e',starts],apart).unref();
const f=require('fs');const go=(then)=>{const t=setInterval(()=>{if(f.existsSync('ticks')){clearInterval(t);then()}},10)};\n`;
  const ticks = (dir: string) => readFileSync(join(dir, 'ticks'), 'utf8').length;
  const pidOf = (dir: string) => Number(readFileSync(join(dir, 'pid'), 'utf8'));
  const quiet = async (dir: string) => {
    const [pid, seen] = [pidOf(dir), ticks(dir)];
    try {
      await wait(300);
      assert.equal(ticks(dir), seen, 'nothing writes any more');
      assert.throws(() => process.kill(pid, 0), /ESRCH/);
    } finally {
      spawnSync('/bin/kill', ['-9', String(pid)]);
    }
  };

  it('after its own end', async () => {
    const dir = folder();
    const res = await run(dir, `${LEAVES}go(()=>{console.log('said');process.exit(3)})`);
    assert.deepEqual([res.code, res.cut, res.output], [3, undefined, 'said\n']);
    await quiet(dir);
  });

  it('after a stop', async () => {
    const dir = folder();
    const stop = new AbortController();
    const ended = run(dir, `${LEAVES}setInterval(()=>{},1000)`, { signal: stop.signal });
    while (!existsSync(join(dir, 'ticks'))) await wait(20);
    stop.abort();
    assert.equal((await ended).cut, 'over');
    await quiet(dir);
  });

  it('after its time', async () => {
    const dir = folder();
    assert.equal((await run(dir, `${LEAVES}setInterval(()=>{},1000)`, { limitMs: 3000 })).cut, 'over');
    await quiet(dir);
  });

  it('and is never taken for over when NERV cannot tell', async () => {
    const dir = folder();
    const res = await run(dir, `${LEAVES}go(()=>{process.kill(process.ppid,'SIGKILL')})`);
    spawnSync('/bin/kill', ['-9', String(pidOf(dir))]);
    assert.equal(res.cut, 'left');
  });

  it('a script cannot hold the lock of the one check, nor can what it started', async () => {
    const lock = join(folder(), 'check.lock');
    const dir = folder();
    const tries = `const o=(flag)=>{try{f.openSync(${JSON.stringify(lock)},flag);return 'open'}catch(e){return e.code}};`;
    const res = await run(dir, `${LEAVES}${tries}go(()=>{console.log(o('r'),o('r+'));process.exit()})`, { lock });
    assert.equal(res.output, 'EPERM EPERM\n');
    const began = Date.now();
    assert.equal((await run(folder(), '', { lock })).code, 0);
    assert.ok(Date.now() - began < 5000);
  });
});
