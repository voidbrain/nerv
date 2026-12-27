// F-216-T15: parsing failure places from real tool outputs, colour codes, Windows paths, and accessible link labels.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  candidatePaths,
  failureLinkLabel,
  failurePlacesInLine,
  failurePlacesInText,
  linkedSegments,
  MAX_FAILURE_PATH_LENGTH,
  MAX_FAILURE_PLACES_BODY,
  stripAnsi,
  type FailurePlace,
} from '../src/failure-places.ts';

const sliceOf = (line: string, place: FailurePlace) => stripAnsi(line).slice(place.start, place.end);

test('stripAnsi removes SGR, CSI and OSC colour codes while leaving plain text intact', () => {
  const coloured = '\x1b[96msrc/dates.ts\x1b[0m:\x1b[93m48\x1b[0m:\x1b[93m11\x1b[0m - \x1b[91merror\x1b[0m TS2322';
  assert.equal(stripAnsi(coloured), 'src/dates.ts:48:11 - error TS2322');
  const osc = '\x1b]8;;https://example.invalid\x07dates.ts:48:11\x1b]8;;\x07';
  assert.equal(stripAnsi(osc), 'dates.ts:48:11');
});

test('parses tsc classic and pretty outputs, with colour codes and Windows paths', () => {
  const classic = "src/dates.ts(48,11): error TS2322: Type 'string' is not assignable to type 'number'.";
  const cPlaces = failurePlacesInLine(classic);
  assert.equal(cPlaces.length, 1);
  assert.deepEqual(cPlaces[0], { path: 'src/dates.ts', line: 48, column: 11, start: 0, end: 19 });
  assert.equal(sliceOf(classic, cPlaces[0]!), 'src/dates.ts(48,11)');

  const pretty =
    '\x1b[96msrc/dates.ts\x1b[0m:\x1b[93m48\x1b[0m:\x1b[93m11\x1b[0m - \x1b[91merror\x1b[0m TS2322: Bad type.';
  const pPlaces = failurePlacesInLine(pretty);
  assert.equal(pPlaces.length, 1);
  assert.deepEqual(pPlaces[0], { path: 'src/dates.ts', line: 48, column: 11, start: 0, end: 18 });
  assert.equal(sliceOf(pretty, pPlaces[0]!), 'src/dates.ts:48:11');

  const winClassic = 'C:\\work\\nerv\\src\\dates.ts(48,11): error TS2322: Bad type.';
  const wcPlaces = failurePlacesInLine(winClassic);
  assert.equal(wcPlaces.length, 1);
  assert.equal(wcPlaces[0]!.path, 'C:\\work\\nerv\\src\\dates.ts');
  assert.equal(wcPlaces[0]!.line, 48);
  assert.equal(wcPlaces[0]!.column, 11);
  assert.equal(sliceOf(winClassic, wcPlaces[0]!), 'C:\\work\\nerv\\src\\dates.ts(48,11)');

  const winPretty = 'C:\\work\\nerv\\src\\dates.ts:48:11 - error TS2322: Bad type.';
  const wpPlaces = failurePlacesInLine(winPretty);
  assert.equal(wpPlaces.length, 1);
  assert.equal(wpPlaces[0]!.path, 'C:\\work\\nerv\\src\\dates.ts');
  assert.equal(wpPlaces[0]!.line, 48);
  assert.equal(wpPlaces[0]!.column, 11);
  assert.equal(sliceOf(winPretty, wpPlaces[0]!), 'C:\\work\\nerv\\src\\dates.ts:48:11');
});

test('parses eslint compact, unix and stylish multi-line outputs, including colour codes and Windows paths', () => {
  const compact =
    "/Users/dev/nerv/src/dates.ts: line 48, col 11, Error - 'x' is defined but never used (no-unused-vars)";
  const cPlaces = failurePlacesInLine(compact);
  assert.equal(cPlaces.length, 1);
  assert.equal(cPlaces[0]!.path, '/Users/dev/nerv/src/dates.ts');
  assert.equal(cPlaces[0]!.line, 48);
  assert.equal(cPlaces[0]!.column, 11);
  assert.equal(sliceOf(compact, cPlaces[0]!), '/Users/dev/nerv/src/dates.ts: line 48, col 11');

  const winCompact =
    'C:\\dev\\nerv\\src\\dates.ts: line 12, col 4, Warning - Unexpected console statement (no-console)';
  const wcPlaces = failurePlacesInLine(winCompact);
  assert.equal(wcPlaces.length, 1);
  assert.equal(wcPlaces[0]!.path, 'C:\\dev\\nerv\\src\\dates.ts');
  assert.equal(wcPlaces[0]!.line, 12);
  assert.equal(wcPlaces[0]!.column, 4);

  const unix = "src/dates.ts:48:11: 'x' is defined but never used [Error/no-unused-vars]";
  const uPlaces = failurePlacesInLine(unix);
  assert.equal(uPlaces.length, 1);
  assert.equal(uPlaces[0]!.path, 'src/dates.ts');
  assert.equal(uPlaces[0]!.line, 48);
  assert.equal(uPlaces[0]!.column, 11);
  assert.equal(sliceOf(unix, uPlaces[0]!), 'src/dates.ts:48:11');

  const stylish = [
    '\x1b[4mC:\\dev\\nerv\\src\\dates.ts\x1b[24m',
    '  \x1b[2m48:11\x1b[22m  \x1b[31merror\x1b[39m    Unused variable  @typescript-eslint/no-unused-vars',
    '  \x1b[2m52:3\x1b[22m   \x1b[33mwarning\x1b[39m  Unexpected note  no-console',
    '',
    '  99:1  error  orphan line after blank does not bind',
  ].join('\n');
  const lines = failurePlacesInText(stylish);
  assert.equal(lines[0]!.places.length, 0);
  assert.equal(lines[1]!.places.length, 1);
  assert.equal(lines[1]!.places[0]!.path, 'C:\\dev\\nerv\\src\\dates.ts');
  assert.equal(lines[1]!.places[0]!.line, 48);
  assert.equal(lines[1]!.places[0]!.column, 11);
  assert.equal(lines[1]!.line.slice(lines[1]!.places[0]!.start, lines[1]!.places[0]!.end), '48:11');
  assert.equal(lines[2]!.places.length, 1);
  assert.equal(lines[2]!.places[0]!.line, 52);
  assert.equal(lines[2]!.places[0]!.column, 3);
  assert.equal(lines[4]!.places.length, 0);
});

test('parses node --test stack lines and YAML locations while ignoring node: internals', () => {
  const stack = '    at TestContext.<anonymous> (file:///Users/dev/nerv/test/calendar.spec.ts:21:5)';
  const sPlaces = failurePlacesInLine(stack);
  assert.equal(sPlaces.length, 1);
  assert.equal(sPlaces[0]!.path, '/Users/dev/nerv/test/calendar.spec.ts');
  assert.equal(sPlaces[0]!.line, 21);
  assert.equal(sPlaces[0]!.column, 5);
  assert.equal(sliceOf(stack, sPlaces[0]!), 'file:///Users/dev/nerv/test/calendar.spec.ts:21:5');

  const winFileUrl = '    at file:///C:/work/nerv/test/calendar.spec.ts:64:5';
  const wfPlaces = failurePlacesInLine(winFileUrl);
  assert.equal(wfPlaces.length, 1);
  assert.equal(wfPlaces[0]!.path, 'C:/work/nerv/test/calendar.spec.ts');
  assert.equal(wfPlaces[0]!.line, 64);
  assert.equal(wfPlaces[0]!.column, 5);

  const winStack = '    at Object.<anonymous> (C:\\work\\nerv\\test\\calendar.spec.ts:64:5)';
  const wsPlaces = failurePlacesInLine(winStack);
  assert.equal(wsPlaces.length, 1);
  assert.equal(wsPlaces[0]!.path, 'C:\\work\\nerv\\test\\calendar.spec.ts');
  assert.equal(wsPlaces[0]!.line, 64);
  assert.equal(wsPlaces[0]!.column, 5);

  const yamlLoc = "  location: '/Users/dev/nerv/test/calendar.spec.ts:21:5'";
  const yPlaces = failurePlacesInLine(yamlLoc);
  assert.equal(yPlaces.length, 1);
  assert.equal(yPlaces[0]!.path, '/Users/dev/nerv/test/calendar.spec.ts');
  assert.equal(yPlaces[0]!.line, 21);
  assert.equal(yPlaces[0]!.column, 5);

  const nodeInternal = '    at Test.runInAsyncScope (node:async_hooks:206:9)';
  assert.equal(failurePlacesInLine(nodeInternal).length, 0);
  const nodeRunner = '    at async Test.run (node:internal/test_runner/test:888:7)';
  assert.equal(failurePlacesInLine(nodeRunner).length, 0);
});

test('parses vitest, playwright and swift outputs with Windows paths and line-only XCTest lines', () => {
  const vitest = ' \x1b[36m❯\x1b[39m src/calendar.spec.ts:21:5';
  const vPlaces = failurePlacesInLine(vitest);
  assert.equal(vPlaces.length, 1);
  assert.equal(vPlaces[0]!.path, 'src/calendar.spec.ts');
  assert.equal(vPlaces[0]!.line, 21);
  assert.equal(vPlaces[0]!.column, 5);

  const pw = '  1) [chromium] › tests/calendar.spec.ts:21:5 › shows week numbers ───';
  const pwPlaces = failurePlacesInLine(pw);
  assert.equal(pwPlaces.length, 1);
  assert.equal(pwPlaces[0]!.path, 'tests/calendar.spec.ts');
  assert.equal(pwPlaces[0]!.line, 21);
  assert.equal(pwPlaces[0]!.column, 5);
  assert.equal(sliceOf(pw, pwPlaces[0]!), 'tests/calendar.spec.ts:21:5');

  const pwWin = '  1) [webkit] › e2e\\login.spec.ts:14:7 › signs in';
  const pwwPlaces = failurePlacesInLine(pwWin);
  assert.equal(pwwPlaces.length, 1);
  assert.equal(pwwPlaces[0]!.path, 'e2e\\login.spec.ts');
  assert.equal(pwwPlaces[0]!.line, 14);
  assert.equal(pwwPlaces[0]!.column, 7);

  const swiftErr =
    "/Users/dev/App/Sources/App/Dates.swift:48:11: error: cannot convert value of type 'String' to 'Int'";
  const swPlaces = failurePlacesInLine(swiftErr);
  assert.equal(swPlaces.length, 1);
  assert.equal(swPlaces[0]!.path, '/Users/dev/App/Sources/App/Dates.swift');
  assert.equal(swPlaces[0]!.line, 48);
  assert.equal(swPlaces[0]!.column, 11);
  assert.equal(sliceOf(swiftErr, swPlaces[0]!), '/Users/dev/App/Sources/App/Dates.swift:48:11');

  const swiftWin = 'C:\\dev\\App\\Sources\\Dates.swift:48:11: warning: immutable value was never used';
  const swwPlaces = failurePlacesInLine(swiftWin);
  assert.equal(swwPlaces.length, 1);
  assert.equal(swwPlaces[0]!.path, 'C:\\dev\\App\\Sources\\Dates.swift');
  assert.equal(swwPlaces[0]!.line, 48);
  assert.equal(swwPlaces[0]!.column, 11);

  const xcTest =
    '/Users/dev/App/Tests/CalendarTests.swift:21: error: -[CalendarTests testWeek] : XCTAssertEqual failed';
  const xcPlaces = failurePlacesInLine(xcTest);
  assert.equal(xcPlaces.length, 1);
  assert.equal(xcPlaces[0]!.path, '/Users/dev/App/Tests/CalendarTests.swift');
  assert.equal(xcPlaces[0]!.line, 21);
  assert.equal(xcPlaces[0]!.column, undefined);
  assert.equal(sliceOf(xcTest, xcPlaces[0]!), '/Users/dev/App/Tests/CalendarTests.swift:21');
});

test('parses multiple places on one summary line and rejects addresses, timestamps and ports', () => {
  const summary =
    'The build stops on a type error (dates.ts:48:11), and two tests fail (calendar.spec.ts:21:5, calendar.spec.ts:64:5).';
  const places = failurePlacesInLine(summary);
  assert.deepEqual(
    places.map((p) => [p.path, p.line, p.column, summary.slice(p.start, p.end)]),
    [
      ['dates.ts', 48, 11, 'dates.ts:48:11'],
      ['calendar.spec.ts', 21, 5, 'calendar.spec.ts:21:5'],
      ['calendar.spec.ts', 64, 5, 'calendar.spec.ts:64:5'],
    ],
  );

  for (const noise of [
    'See https://example.invalid/src/dates.ts:48:11 for details.',
    'Open http://127.0.0.1:4317/dates.ts:48:11 now.',
    'Remote file://other.host/src/dates.ts:48:11 is untrusted.',
    'Scheme javascript:dates.ts:48:11 is ignored.',
    'Listen on 127.0.0.1:4317 at 10:12:08 or 2026-12-22T10:12:08Z.',
    'Release v1.2.3:4 and line zero dates.ts:0:1.',
  ]) {
    const found = failurePlacesInLine(noise);
    assert.equal(found.length, 0, `expected no places in: ${noise}`);
  }
});

test('linkedSegments links only resolved places and builds Italian and English accessible names', () => {
  const text = 'Error in dates.ts:48:11 and secret.ts:5:1\nAlso unchanged.ts:10';
  const resolved = {
    'dates.ts': { kind: 'changes' as const, path: 'src/dates.ts', fileIndex: 0, modified: true },
    'unchanged.ts': {
      kind: 'github' as const,
      path: 'src/unchanged.ts',
      url: 'https://github.com/example/sample/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/unchanged.ts',
    },
  };
  const segments = linkedSegments(text, resolved);
  const links = segments.filter((s) => s.kind === 'link');
  assert.equal(links.length, 2);
  assert.equal(links[0]!.text, 'dates.ts:48:11');
  assert.equal(links[0]!.target.kind, 'changes');
  assert.equal(links[1]!.text, 'unchanged.ts:10');
  assert.equal(
    links[1]!.href,
    'https://github.com/example/sample/blob/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/unchanged.ts#L10',
  );
  // Plain text reconstruction equals the stripped input.
  assert.equal(segments.map((s) => s.text).join(''), text);

  assert.equal(
    failureLinkLabel(links[0]!.target, links[0]!.place, 'en'),
    'Open src/dates.ts, line 48, column 11, in Changes',
  );
  assert.equal(
    failureLinkLabel(links[0]!.target, links[0]!.place, 'it'),
    'Apri src/dates.ts, riga 48, colonna 11, in Modifiche',
  );
  assert.equal(failureLinkLabel(links[1]!.target, links[1]!.place, 'en'), 'Open src/unchanged.ts, line 10, on GitHub');
  assert.equal(failureLinkLabel(links[1]!.target, links[1]!.place, 'it'), 'Apri src/unchanged.ts, riga 10, su GitHub');
  const fileTarget = { kind: 'file' as const, path: 'src/lib.ts', place: 'project:sample/job-1' };
  const filePlace = { path: 'lib.ts', line: 7, start: 0, end: 8 };
  assert.equal(failureLinkLabel(fileTarget, filePlace, 'en'), 'Open src/lib.ts, line 7, in the file viewer');
  assert.equal(failureLinkLabel(fileTarget, filePlace, 'it'), 'Apri src/lib.ts, riga 7, nel visualizzatore file');
});

test('F-216-T15: a long line with no place is read at once', () => {
  const started = performance.now();
  for (const text of ['a'.repeat(50_000), 'a.'.repeat(25_000), '/'.repeat(50_000), '+'.repeat(50_000)])
    assert.equal(failurePlacesInText(text)[0]!.places.length, 0);
  assert.ok(performance.now() - started < 1_000);
});

test('candidatePaths drops over-long paths and stops before the request body limit', () => {
  const atLimit = `${'a'.repeat(MAX_FAILURE_PATH_LENGTH - 3)}.ts`;
  const tooLong = `${'b'.repeat(MAX_FAILURE_PATH_LENGTH - 2)}.ts`;
  assert.equal(atLimit.length, MAX_FAILURE_PATH_LENGTH);
  assert.equal(tooLong.length, MAX_FAILURE_PATH_LENGTH + 1);

  const kept = candidatePaths([`${tooLong}:1:1`, `${atLimit}:2:3`, 'src/dates.ts:48:11']);
  assert.deepEqual(kept, [atLimit, 'src/dates.ts']);

  // 200 paths of 170 characters would exceed the 32,768-byte JSON body limit.
  const many = Array.from({ length: 200 }, (_, i) => `p${String(i).padStart(3, '0')}/${'x'.repeat(162)}.ts`);
  assert.equal(many[0]!.length, 170);
  const bounded = candidatePaths(many.map((p) => `${p}:1:1`));
  assert.ok(bounded.length > 0 && bounded.length < many.length);
  assert.ok(Buffer.byteLength(JSON.stringify({ paths: bounded })) <= MAX_FAILURE_PLACES_BODY);
  const withNext = [...bounded, many[bounded.length]!];
  assert.ok(Buffer.byteLength(JSON.stringify({ paths: withNext })) > MAX_FAILURE_PLACES_BODY);

  // JSON escaping doubles backslashes; byte counting must still stay within the body limit.
  const winSeg = '\\x'.repeat(50);
  const winMany = Array.from({ length: 200 }, (_, i) => `C:\\p${String(i).padStart(3, '0')}${winSeg}\\a.ts`);
  const winBounded = candidatePaths(winMany.map((p) => `${p}:1:1`));
  assert.ok(winBounded.length > 0 && winBounded.length < winMany.length);
  assert.ok(Buffer.byteLength(JSON.stringify({ paths: winBounded })) <= MAX_FAILURE_PLACES_BODY);
});
