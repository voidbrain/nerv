// B-533-T01: fails when a tracked file under docs/ or test/ holds a printer serial number or a private LAN address
// (a pasted error message carries both). It names the file and line, never the value. Invented examples use the
// documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) and serials that are zeros after the model code.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const PRIVATE_IPV4 =
  /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?!\d|\.\d)/g;
// Bambu Lab: 15 capitals and digits, two digits first; six of them name the model and revision.
const PRINTER_SERIAL = /(?<![0-9A-Za-z])(?=\d*[A-Z])\d{2}[0-9A-Z]{4}(?!0{9})[0-9A-Z]{9}(?![0-9A-Za-z])/;

/** Tests that need a private address, each with its invented addresses and why. */
const NEEDS_PRIVATE = {
  'test/egress-proxy.test.ts': ['10.0.0.1 10.0.0.7 192.168.1.1', 'the egress proxy blocks private ranges'],
  'test/openverse.test.ts': ['10.0.0.5 10.0.0.9 192.168.1.2', 'image downloads refuse private hosts'],
  'test/gate.test.ts': ['10.0.0.1', 'a local model on the LAN is refused'],
  'test/model.test.ts': ['192.168.1.5', 'a local model on the LAN is refused'],
  'test/remote-inference-config.test.ts': [
    '10.0.0.5 192.168.1.5 192.168.1.10',
    'remote inference refuses LAN addresses',
  ],
  'test/orchestration-selection.test.ts': ['192.168.1.5 192.168.1.50', 'remote inference refuses LAN addresses'],
  'test/panel-server.test.ts': ['10.0.0.7 172.20.10.3 192.168.4.9', 'the panel answers the home network only'],
  'test/fixtures/fake-printer.ts': ['192.168.0.50', 'prints.printer takes a private address only'],
  'test/peer-approval.test.ts': ['192.168.0.50', 'prints.printer takes a private address only'],
  'test/printer-lan.test.ts': ['192.168.0.255', 'prints.printer refuses a broadcast address'],
};

const files = execFileSync('git', ['ls-files', '-z', '--', 'docs', 'test'], {
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);
const problems = [];
for (const file of files) {
  let buf;
  try {
    buf = readFileSync(file);
  } catch {
    continue; // deleted in the working tree
  }
  if (buf.includes(0)) continue; // binary
  const allowed = NEEDS_PRIVATE[file]?.[0].split(' ') ?? [];
  buf
    .toString('utf8')
    .split('\n')
    .forEach((line, i) => {
      if ((line.match(PRIVATE_IPV4) ?? []).some((address) => !allowed.includes(address)))
        problems.push(`${file}:${i + 1}: a private LAN address`);
      if (PRINTER_SERIAL.test(line)) problems.push(`${file}:${i + 1}: a printer serial number`);
    });
}
if (problems.length) {
  console.error(
    `Device details in public files (values not shown):\n${problems.join('\n')}\n` +
      'Use an address from 192.0.2.0/24, 198.51.100.0/24 or 203.0.113.0/24, and a serial that is zeros after the model ' +
      'code (01S00C000000000). A test that needs a private address is listed in tools/check-device-details.mjs.',
  );
  process.exitCode = 1;
} else console.log(`No printer serial number or private LAN address in ${files.length} files under docs/ and test/.`);
