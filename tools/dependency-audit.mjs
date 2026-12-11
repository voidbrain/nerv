// Runs `npm audit --omit=dev --audit-level=high --json` and reports high and critical findings in production
// dependencies (F-106-T01). `audit.dependencies` in .harness.json: "warn" (default: prints them, exits 0), "enforce"
// (exits 1 on a high or critical finding, or when the answer cannot be read) or "off". A registry error, an offline
// run or output it cannot read is unknown, never clean.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

let setting = 'warn';
if (existsSync('.harness.json'))
  setting = JSON.parse(readFileSync('.harness.json', 'utf8')).audit?.dependencies ?? 'warn';
if (!['warn', 'enforce', 'off'].includes(setting)) {
  console.error(
    `✗ audit.dependencies must be "warn", "enforce" or "off" in .harness.json, not ${JSON.stringify(setting)}.`,
  );
  process.exit(1);
}
if (setting === 'off') {
  console.log('Dependency audit: off (audit.dependencies in .harness.json).');
  process.exit(0);
}
const fail = setting === 'enforce' ? 1 : 0;
const r = spawnSync('npm', ['audit', '--omit=dev', '--audit-level=high', '--json'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
let report;
try {
  report = JSON.parse(r.stdout);
} catch {
  // read below as unknown
}
const counts = report?.metadata?.vulnerabilities;
if (!counts || report.error) {
  const why = report?.error
    ? `${report.error.code ?? 'error'}: ${report.error.summary ?? ''}`.trim().replace(/\.$/, '')
    : `could not read npm audit's answer${r.error ? ` (${r.error.message})` : ''}`;
  const next = report?.error?.code === 'ENOLOCK' ? 'Create one (npm install) and run it again' : 'Run it again online';
  console.log(`! Dependency audit unknown: ${why}. ${next}; it is not clean until it reads.`);
  process.exit(fail);
}
const others = ['moderate', 'low']
  .filter((s) => counts[s])
  .map((s) => `${counts[s]} ${s}`)
  .join(', ');
const serious = ['critical', 'high'].filter((s) => counts[s]);
if (!serious.length) {
  console.log(
    `Dependency audit: no high or critical finding in production dependencies${others ? ` (${others})` : ''}.`,
  );
  process.exit(0);
}
const names = Object.entries(report.vulnerabilities ?? {})
  .filter(([, v]) => ['critical', 'high'].includes(v.severity))
  .map(([name, v]) => `${name} (${v.severity})`);
console.log(
  `! Dependency audit: ${serious.map((s) => `${counts[s]} ${s}`).join(', ')} in production dependencies: ${names.join(', ')}. Update or replace them (npm audit for details).`,
);
process.exit(fail);
