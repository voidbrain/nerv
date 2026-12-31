// F-029, B-444-T17: suite manifest and source-input hashing, kept apart from tools/evaluate.mjs so quick checks read
// them without importing the suite runner.
import {readFileSync,realpathSync,lstatSync,readdirSync,existsSync} from 'node:fs';
import {resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
export function readSuite(at=root){
 const suite=JSON.parse(readFileSync(resolve(at,'evals/suite.json'),'utf8'));
 if(suite.schemaVersion!==1||typeof suite.id!=='string'||!Array.isArray(suite.groups)||!suite.groups.length||!Array.isArray(suite.notCovered))throw Error('Invalid evaluation suite');
 const ids=new Set();
 for(const group of suite.groups){
  if(!/^[a-z][a-z0-9-]{0,50}$/.test(group.id)||ids.has(group.id)||!Array.isArray(group.files)||!group.files.length||!Array.isArray(group.families)||!group.families.length||!Number.isInteger(group.minimumTests)||group.minimumTests<1)throw Error('Invalid/duplicate evaluation group');ids.add(group.id);
  for(const file of group.files){
   if(typeof file!=='string'||!/^test\/[a-z0-9.-]+\.(?:test\.ts|test\.mjs|browser\.mjs)$/.test(file))throw Error('Invalid scenario file');
   const path=resolve(at,file),rel=relative(realpathSync(at),realpathSync(path));
   if(lstatSync(path).isSymbolicLink()||rel.startsWith('..')||isAbsolute(rel))throw Error('Scenario file escapes repository');
  }
  // F-191-T28: a group that needs more than the usual 300 s names its own limit.
  if(group.timeoutMs!==undefined&&(!Number.isInteger(group.timeoutMs)||group.timeoutMs<300000||group.timeoutMs>900000))throw Error('Invalid evaluation group time limit');
  if(group.families.some(f=>typeof f!=='string'||!f.trim()))throw Error('Invalid scenario family');
 }
 for(const gap of suite.notCovered)if(!gap.branch||!gap.owner||!gap.reason)throw Error('Coverage gaps must name their owner and reason');
 return suite;
}
// B-058: OS metadata (Finder, Explorer) and files Git ignores are not source; untracked files Git does not ignore are
// (F-029). Tracked files always count. Outside a Git repository only the OS metadata filter applies.
const osMetadata=/^(\.DS_Store|\._.*|Thumbs\.db|desktop\.ini)$/i;
function gitIgnored(at,files){
 if(!files.length)return new Set();
 const r=spawnSync('git',['check-ignore','-z','--stdin'],{cwd:at,input:files.join('\0'),encoding:'utf8',timeout:10000});
 return r.status===0?new Set(r.stdout.split('\0').filter(Boolean)):new Set();
}
export function sourceInputs(at=root,includeBuild=false){
 const files=new Set(),walk=file=>{
  const path=resolve(at,file);if(!existsSync(path))return;
  if(osMetadata.test(file.split('/').pop()))return;
  const stat=lstatSync(path);if(stat.isSymbolicLink())throw Error('Symlink source cannot be frozen: '+file);
  if(stat.isDirectory())for(const name of readdirSync(path).sort())walk(file+'/'+name);else if(stat.isFile())files.add(file);
 };
 for(const dir of ['src','test','shared','web','evals'])walk(dir);
 for(const file of ['package.json','package-lock.json','angular.json','tsconfig.json','.harness.json'])walk(file);
 if(existsSync(resolve(at,'tools')))for(const name of readdirSync(resolve(at,'tools')))if(/^evaluate.*\.mjs$/.test(name))walk('tools/'+name);
 const ignored=gitIgnored(at,[...files]);
 for(const file of ignored)files.delete(file);
 if(includeBuild)walk('dist/web/browser');
 return Object.fromEntries([...files].sort().map(file=>[file,createHash('sha256').update(readFileSync(resolve(at,file))).digest('hex')]));
}
