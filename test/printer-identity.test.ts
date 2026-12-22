// B-456-T01: the FTPS data connection resumes the control connection's TLS session, and a resumed session may show
// no peer certificate. It is accepted only when the control connection's certificate already named the serial; every
// refusal is a fixed reason. Review of #2385 (F-087-T11): a refusal reaches the chat and the model, so it never holds the
// printer's address, its serial or the name in the certificate. Invented serials only.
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
    'The device that answers is not the configured printer (no certificate on a resumed session): nothing was sent.',
  );
});

test('B-456-T01: a fresh session with no certificate is refused, also behind a checked control session', () => {
  assert.equal(
    printerIdentityError(PRINTER, 1025, { resumed: false }, true),
    'The device that answers is not the configured printer (no certificate): nothing was sent.',
  );
});

test('B-456-T01: a certificate naming another serial is refused, resumed or not', () => {
  for (const resumed of [false, true])
    assert.equal(
      printerIdentityError(PRINTER, 990, { cn: '11X11B111111111', resumed }, true),
      'The device that answers is not the configured printer (its certificate names another device): nothing was sent.',
    );
});

test('B-456-T01: the certificate naming the serial is accepted on every port', () => {
  for (const port of [990, 1025, 8883])
    assert.equal(printerIdentityError(PRINTER, port, { cn: PRINTER.serial, resumed: false }, false), undefined);
});

test('F-087-T11: a CN the printer sends never reaches the refusal', () => {
  const problem = printerIdentityError(PRINTER, 990, { cn: `evil\n${'x'.repeat(200)}`, resumed: false }, false)!;
  assert.doesNotMatch(problem, /evil|xxx|\n/);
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
    /\(no certificate on a resumed session\)/,
  );
  const wrong = fakeSocket('11X11B111111111', false);
  assert.match(checkPrinterSocket(PRINTER, 990, wrong)!, /names another device/);
  assert.match(checkPrinterSocket(PRINTER, 1025, fakeSocket(undefined, true), wrong)!, /resumed session/);
});

test('B-456-T01: with no session offered, a socket reporting reuse is not taken as resumed', () => {
  assert.match(checkPrinterSocket(PRINTER, 1025, fakeSocket(undefined, true))!, /\(no certificate\)/);
});
