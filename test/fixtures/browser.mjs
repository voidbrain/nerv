// @ts-check
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import WebSocket from 'ws';
import './temp-folder.ts';
import {pipeHolders} from './held-pipes.ts';
import {testChrome} from '../../tools/test-chrome.mjs';
// B-419: the server's header usage rings read the harness work-usage store; a browser test never reads this machine's
// own (an owner's snapshots made the rings appear and the dashboard axe passes fail on the Mac only). A test that wants
// rings passes its own `usageStore`.
const usageStore=mkdtempSync(join(tmpdir(),'nerv-browser-usage-'));
process.env.NERV_WORK_USAGE_STORE=usageStore;
process.once('exit',()=>rmSync(usageStore,{recursive:true,force:true}));
export async function browser(work){
 const chrome=testChrome();
 if(!chrome)throw Error('Chrome/Chromium required');
 // F-265-T05: Chrome gives a hidden page's process a low priority; on a busy machine it then took 13 s for each step.
 const profile=mkdtempSync(join(tmpdir(),'nerv-eval-browser-')),child=spawn(chrome,['--headless','--use-mock-keychain','--password-store=basic','--no-first-run','--no-default-browser-check','--disable-features=MacAppCodeSignClone','--disable-renderer-backgrounding',...(process.platform==='linux'?['--no-sandbox']:[]),'--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:['ignore','ignore','pipe']});
 const closed=new Promise(done=>child.once('close',()=>done(true)));
 let ws,serial=0;const pending=new Map(),errors=[],network=[],handlers=[];
 try{
  const endpoint=await new Promise((done,fail)=>{let log='';const timer=setTimeout(()=>fail(Error('Chrome startup timeout: '+log)),45000);child.once('error',e=>{clearTimeout(timer);fail(e);});child.once('exit',code=>{clearTimeout(timer);fail(Error('Chrome exited: '+code));});child.stderr.on('data',part=>{log=(log+part).slice(-2000);const match=/DevTools listening on (ws:\/\/\S+)/.exec(log);if(match){clearTimeout(timer);done(match[1]);}});});
  ws=new WebSocket(endpoint);await new Promise((done,fail)=>{ws.once('open',done);ws.once('error',fail);});
  ws.on('message',raw=>{const message=JSON.parse(String(raw));if(message.id){const call=pending.get(message.id);if(call){pending.delete(message.id);clearTimeout(call.timer);message.error?call.fail(Error(JSON.stringify(message.error))):call.done(message.result);}}if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails);for(const h of handlers)if(h.method===message.method)h.hear(message.params);if(message.method==='Network.responseReceived')network.push(message.params.response);});
  const call=(method,params={},sessionId)=>new Promise((done,fail)=>{const id=++serial,timer=setTimeout(()=>{pending.delete(id);fail(Error('Browser call timed out: '+method));},20000);pending.set(id,{done,fail,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
  const {targetId}=await call('Target.createTarget',{url:'about:blank'}),{sessionId}=await call('Target.attachToTarget',{targetId,flatten:true});
  const page=(method,params={})=>call(method,params,sessionId);
  const evaluate=async expression=>{const result=await page('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  const until=async (expression,timeoutMs=15000)=>{const end=Date.now()+timeoutMs;let lastError;while(true){try{if(await evaluate(expression))return;}catch(e){lastError=e;}if(Date.now()>end){const detail=lastError?' (last error: '+lastError.message+')':'';let at='';try{at=' at '+await evaluate('location.href+" ("+document.readyState+"): "+document.documentElement.outerHTML.slice(0,400)');}catch{}throw Error('Browser condition timed out: '+expression+detail+at);}await new Promise(done=>setTimeout(done,50));}};
  await page('Page.enable');await page('Runtime.enable');await page('Page.bringToFront');await page('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  // F-178-T05: the workspace's Mode Auto follows the device; a test starts on a dark device, the look it was written for.
  await page('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  // F-163-T01: `on` hears one kind of page event, such as Fetch.requestPaused to answer for an invented https host.
  // F-265-T05: `call` reaches the whole browser, such as a tab the page opened (Target.getTargets).
  const on=(method,hear)=>void handlers.push({method,hear});
  await work({page,evaluate,until,errors,network,on,call});
 }finally{
  for(const p of pending.values()){clearTimeout(p.timer);p.fail(Error('Browser closed'));}pending.clear();ws?.terminate();
  if(child.exitCode===null)await new Promise(done=>{const timer=setTimeout(()=>child.kill('SIGKILL'),2000);child.once('exit',()=>{clearTimeout(timer);done(undefined);});child.kill();});
  // B-606: Chrome's own processes hold this pipe a little longer than Chrome, mostly under 0.6 s. One that still does after 3 s is
  // named, and the test does not wait for it.
  let late;const gone=await Promise.race([closed,new Promise(done=>{late=setTimeout(done,3000);})]);clearTimeout(late);
  if(!gone){
   const fd=/** @type {{_handle?:{fd?:number}}} */(/** @type {unknown} */(child.stderr))._handle?.fd??-1,file=relative(process.cwd(),process.argv[1]??'unknown file');
   process.stderr.write(`B-606: ${file}: a process outlived Chrome and holds its stderr${[pipeHolders([fd]).join(', ')].filter(Boolean).map(x=>': '+x).join('')}\n`);
  }
  child.stderr.destroy();
  rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});
 }
}

/**
 * F-169-T14: the Workshop search popover covers the views; close it (Escape in the box) before a page's axe pass.
 * @param {(expression: string) => Promise<unknown>} evaluate
 * @param {(expression: string, ms: number) => Promise<unknown>} until
 */
export async function closeSearch(evaluate, until) {
  const box = `document.querySelector('[data-testid="li-search"] input[role="combobox"]')`;
  await evaluate(`${box}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(`${box}?.getAttribute('aria-expanded') !== 'true'`, 5000);
}

/**
 * A JavaScript string literal for a value put into an evaluated expression: JSON.stringify, with `<`, `>`, `/` and the
 * two line separators escaped too, so the value can never close a script or a line (CodeQL js/bad-code-sanitization).
 * @param {string} value
 */
export function jsString(value) {
  return JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/**
 * F-174-T92: picks in a combobox as a person does: the field, some words, Enter on the first option that is left, which
 * must be `label`.
 * @param {{ page: Function, evaluate: Function, until: Function }} on
 * @param {string} id the field's test id
 * @param {string} words
 * @param {string} label
 */
export async function pickByTyping({ page, evaluate, until }, id, words, label) {
  const at = `document.querySelector('[data-testid="${id}"]')`;
  await until(`!!${at}?.querySelector('input:not(:disabled)')`, 15000);
  const first = `${at}.querySelector('[role="option"] .bx-listbox-label')?.textContent.trim() === ${JSON.stringify(label)}`;
  // A terminal that has just opened takes the focus when it is ready, and with it what is typed here: then type again.
  for (let round = 1; ; round++) {
    // Leaving the field, and its list coming in, write its text anew, and that drops a selection: what is typed then
    // stands behind the old text, in every round. So the text is selected once it is written.
    await evaluate(`(async () => {
      const i = ${at}.querySelector('input');
      const drawn = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      i.blur();
      await drawn();
      i.focus();
      await drawn();
      i.select();
    })()`);
    await page('Input.insertText', { text: words });
    try {
      await until(`${first} && ${at}.contains(document.activeElement)`, 4000);
      break;
    } catch (e) {
      if (round === 4) throw e;
    }
  }
  for (const type of ['keyDown', 'keyUp'])
    await page('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await until(`${at}.querySelector('input')?.value === ${JSON.stringify(label)}`, 15000);
}
