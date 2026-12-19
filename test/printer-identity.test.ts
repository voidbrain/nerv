// B-456-T01: the FTPS data connection resumes the control connection's TLS session, and a resumed session may show
// no peer certificate. It is accepted only when the control connection's certificate already named the serial; every
// refusal names the port and the CN it saw. Invented serials only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPrinterSocket, printerIdentityError } from '../src/printer-lan.ts';

const PRINTER = { host: '192.168.0.50', serial: '00M00A000000000', ca: 'C:\\invented\\printer.cer' };

test('B-456-T01: a resumed data session with no certificate is accepted when the control certificate was checked', () => {
  assert.equal(printerIdentityError(PRINTER, 1025, { resumed: true }, true), undefined);
});

test('B-456-T01: a resumed session with no certificate is refused when no checked control session stands behind it', () => {
  assert.equal(
    printerIdentityError(PRINTER, 1025, { resumed: true }, false),
    'The device at 192.168.0.50 is not printer 00M00A000000000 on port 1025 (no certificate on a resumed session): nothing was sent.',
  );
});

test('B-456-T01: a fresh session with no certificate is refused, also behind a checked control session', () => {
  assert.equal(
    printerIdentityError(PRINTER, 1025, { resumed: false }, true),
    'The device at 192.168.0.50 is not printer 00M00A000000000 on port 1025 (no certificate): nothing was sent.',
  );
});

test('B-456-T01: a certificate naming another serial is refused with the CN it named, resumed or not', () => {
  for (const resumed of [false, true])
    assert.equal(
      printerIdentityError(PRINTER, 990, { cn: '11X11B111111111', resumed }, true),
      'The device at 192.168.0.50 is not printer 00M00A000000000 on port 990 (its certificate names 11X11B111111111): nothing was sent.',
    );
});

test('B-456-T01: the certificate naming the serial is accepted on every port', () => {
  for (const port of [990, 1025, 8883])
    assert.equal(printerIdentityError(PRINTER, port, { cn: PRINTER.serial, resumed: false }, false), undefined);
});

test('B-456-T01: a CN the printer sends is shown as short plain text', () => {
  const problem = printerIdentityError(PRINTER, 990, { cn: `evil\n${'x'.repeat(200)}`, resumed: false }, false)!;
  assert.doesNotMatch(problem, /\n/);
  assert.ok(problem.length < 220, problem);
});

// B-456-T01 review (#2049): the wiring: a resumed data socket is accepted only behind a control socket that passed the
// CN check on this path, not behind any socket. Fake sockets: what tls.connect hands secureConnect.
const fakeSocket = (cn: string | undefined, resumed: boolean) => ({
  getPeerCertificate: () => (cn ? { subject: { CN: cn } } : {}),
  isSessionReused: () => resumed,
});

test('B-456-T01: a resumed data socket is accepted behind a control socket whose CN named the serial', () => {
  const control = fakeSocket(PRINTER.serial, false);
  assert.equal(checkPrinterSocket(PRINTER, 990, control), undefined);
  assert.equal(checkPrinterSocket(PRINTER, 1025, fakeSocket(undefined, true), control), undefined);
});

test('B-456-T01: a resumed data socket is refused behind a control socket that never passed the check', () => {
  const unchecked = fakeSocket(PRINTER.serial, false);
  assert.match(
    checkPrinterSocket(PRINTER, 1025, fakeSocket(undefined, true), unchecked)!,
    /on port 1025 \(no certificate on a resumed session\)/,
  );
  const wrong = fakeSocket('11X11B111111111', false);
  assert.match(checkPrinterSocket(PRINTER, 990, wrong)!, /names 11X11B111111111/);
  assert.match(checkPrinterSocket(PRINTER, 1025, fakeSocket(undefined, true), wrong)!, /resumed session/);
});

test('B-456-T01: with no session offered, a socket reporting reuse is not taken as resumed', () => {
  assert.match(checkPrinterSocket(PRINTER, 1025, fakeSocket(undefined, true))!, /\(no certificate\)/);
});
