// F-265-T07: the stand-in's build file, by docs/decisions/app-contract.md: `node build.mjs <empty folder> <commit>`.
// A real app builds that commit of its repository; the stand-in copies itself and says it is the newer version.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, commit] = process.argv.slice(2);
const own = (name) => new URL(name, import.meta.url);
for (const name of ['server.mjs', 'build.mjs']) copyFileSync(own(name), join(folder, name));
const app = JSON.parse(readFileSync(own('app.json'), 'utf8'));
app.version = '1.3.0';
app.source.commit = commit;
writeFileSync(join(folder, 'app.json'), JSON.stringify(app, null, 2));
console.log(Object.keys(process.env).filter((k) => !k.startsWith('__')).sort().join());
