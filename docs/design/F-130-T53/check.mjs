import {createRequire} from 'module';
const {chromium}=createRequire(new URL('../../../package.json', import.meta.url))('playwright-core');
const [P, T] = process.argv.slice(2); // the folder of index.html, the folder for the pictures
const b=await chromium.launch({executablePath:process.env.CHROME_BIN});
for(const [n,w] of [['desktop',1280],['tablet',820],['390',390]]){
 const c=await b.newContext({viewport:{width:w,height:900},deviceScaleFactor:n==='390'?2:1.5,hasTouch:n==='390',isMobile:n==='390'});const p=await c.newPage();
 const errs=[];p.on('pageerror',e=>errs.push(e.message));p.setDefaultTimeout(4000);
 await p.goto('file://'+P+'index.html');await p.waitForTimeout(200);
 const snap=f=>p.screenshot({path:f,fullPage:true});
 const chk=()=>p.evaluate(()=>{const o=[];if(document.documentElement.scrollWidth>innerWidth)o.push('hscroll '+document.documentElement.scrollWidth);
  for(const e of document.querySelectorAll('.node b,.node small,.word,.fig .d,.seat span,.btn,.strip .val,.brand,.hub span'))if(e.scrollWidth>e.clientWidth+1&&e.clientWidth)o.push('cut '+e.textContent);
  const N=[...document.querySelectorAll('.node,.hub')].map(e=>[e.textContent,e.getBoundingClientRect()]);N.forEach(([a,r],i)=>{const m=document.querySelector('#map').getBoundingClientRect();if(r.right>m.right+1||r.left<m.left-1)o.push('out '+a);N.slice(i+1).forEach(([d,q])=>{if(r.left<q.right&&q.left<r.right&&r.top<q.bottom&&q.top<r.bottom)o.push(a+' x '+d)})});return o});
 const txt=s=>p.evaluate(s=>document.querySelector(s).innerText.replace(/\s+/g,' '),s);
 for(const s of ['calm','drift','lost']){await p.check(`[value=${s}]`,{force:true});await p.waitForTimeout(80);console.log(n,s,await chk(),'|',await txt('#verdict'),'|',await txt('#figs'),'|',await txt('#nsay'),'|',await txt('#lim5'));if(n!=='tablet'||s==='lost')await snap(P+(n==='tablet'?'':'')+`${n}-${s}.png`)}
 await p.check('[value=calm]',{force:true});
 await p.click('#crt');await p.waitForTimeout(5000);if(n!=='tablet')await snap(P+`${n}-calm-crt.png`);await p.click('#crt');
 // controls by keyboard
 await p.focus('#n');for(let i=0;i<3;i++)await p.keyboard.press('ArrowRight');console.log('slider',await txt('#nsay'),'|',await txt('#lim5'),await chk());
 await p.focus('[data-q="1"]');await p.keyboard.press('Space');console.log('switch',await txt('#figs'),await txt('#live'),'focus',await p.evaluate(()=>document.activeElement.dataset.q));
 for(const q of [0,2,3,4])await p.click(`[data-q="${q}"]`);console.log('all off',await txt('#verdict'),await txt('#figs'),await txt('#nsay'),await txt('#lim5'));
 for(const q of [0,1,2,3,4])await p.click(`[data-q="${q}"]`);
 await p.focus('#map [tabindex="0"]');const seq=[];for(const k of ['ArrowDown','ArrowRight','ArrowRight','ArrowRight','ArrowUp','ArrowLeft']){await p.keyboard.press(k);seq.push(await p.evaluate(()=>document.activeElement.getAttribute('aria-label')))}await p.keyboard.press('Enter');console.log('map',seq,await txt('#read'));
 if (n === '390') await p.tap('.seat:nth-child(3)');
 else await p.click('.seat:nth-child(3)');console.log(await txt('#jsay'));
 await p.focus('#lid');await p.keyboard.press('Enter');await p.waitForTimeout(500);await (await p.$('#guard')).screenshot({path:T+n+'-cover.png'});console.log(await txt('#gsay'),await p.evaluate(()=>document.activeElement.id));await p.keyboard.press('Escape');console.log(await txt('#gsay'));
 await p.keyboard.press('Enter');await p.keyboard.press('Enter');console.log(await txt('#gsay'),await txt('.fig:last-child'));
 await p.click('#bskip');await p.waitForTimeout(6500);console.log('reset',await txt('#resetsay'),await txt('#lim5'),await txt('#live'));
 await p.click('#bparts');await p.waitForTimeout(100);console.log('parts',await chk());await snap(T+n+'-parts.png');
 await p.emulateMedia({reducedMotion:'reduce'});await p.click('#crt');console.log('reduced: moving',await p.evaluate(()=>document.getAnimations().length));
 console.log('errors',errs);await c.close()}
await b.close();
