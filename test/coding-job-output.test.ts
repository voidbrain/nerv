import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  JobOutput,
  offersJobActions,
  OUTPUT_BOUND,
  OUTPUT_PART,
  outputPart,
  readOutputEvents,
  redactDiff,
  redactFile,
  redactOutput,
} from '../src/coding-job-output.ts';
import { JobEvents } from '../src/job-events.ts';

// F-090-T10: a coding job's live output, bounded, redacted, read-only. Invented secrets only (never real ones).
describe('F-090-T10 redaction', () => {
  it('hides tokens, keys and secrets but keeps the rest of the line', () => {
    const lines = [
      'push with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 now',
      'export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      'Authorization: Bearer abcdef1234567890abcdef1234567890',
      '{"token": "c3VwZXItc2VjcmV0LXZhbHVlLWZvci10ZXN0cw=="}',
      'password=hunter2-invented',
      'aws AKIAABCDEFGHIJKLMNOP key',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
    ].join('\n');
    const out = redactOutput(lines);
    for (const secret of [
      'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
      'abcdef1234567890abcdef1234567890',
      'c3VwZXItc2VjcmV0LXZhbHVlLWZvci10ZXN0cw==',
      'hunter2-invented',
      `AKIA${'ABCDEFGHIJKLMNOP'}`,
    ])
      assert.ok(!out.includes(secret), `redacted: ${secret}`);
    assert.match(out, /push with \[redacted\] now/);
    assert.match(out, /PRIVATE KEY/);
    assert.equal(redactOutput('npm test: 12 passing'), 'npm test: 12 passing');
  });

  // B-550: a text that was only the secret kept it, with [redacted] after it.
  const x = 'inventedINVENTED0123456789';
  for (const [name, secret, hidden] of [
    ['GitHub token', `ghp_${x}`, '[redacted]'],
    ['GitHub fine-grained token', `github_pat_${x}`, '[redacted]'],
    ['sk- key', `sk-${x}`, '[redacted]'],
    ['sk-ant- key', `sk-ant-${x}`, '[redacted]'],
    ['AWS key', `AKIA${'INVENTEDINVENTED'}`, '[redacted]'],
    ['Slack token', `xoxb-${x}`, '[redacted]'],
    ['Bearer', `Bearer ${x}`, 'Bearer [redacted]'],
    ['token word', `token ${x}`, 'token [redacted]'],
    ['JSON value', `"api_key": "${x}"`, '"api_key": "[redacted]"'],
    ['environment value', `INVENTED_SECRET=${x}`, 'INVENTED_SECRET=[redacted]'],
    ['plain value', `api_key=${x}`, 'api_key=[redacted]'],
  ] as const)
    it(`B-550: hides a ${name} that is the whole text, and one inside it`, () => {
      for (const [before, after] of [
        ['', ''],
        ['', '\n'],
        ['\n', ''],
        ['', ' end'],
        ['start ', ''],
        ['start ', ' end\n'],
        ['first\n', '\nlast\n'],
      ] as const)
        assert.equal(redactOutput(before + secret + after), before + hidden + after);
    });

  it('B-550: a command that prints only a token shows no token in the job view', () => {
    const events = new JobEvents();
    events.add({
      kind: 'command',
      title: 'print it',
      details: { outputTail: `ghp_${x}` },
      start: '',
      foldKey: 'command',
    });
    const output = new JobOutput();
    output.append(`ghp_${x}\n`);
    assert.ok(!JSON.stringify(events.read()).includes(x));
    assert.ok(!output.read(0).text.includes(x));
  });

  it('B-550-T02: hides a password in a web address, and only that', () => {
    for (const [text, hidden] of [
      [`https://user:${x}@host.invalid/a.git`, 'https://user:[redacted]@host.invalid/a.git'],
      [
        `origin\thttps://:${x}@host.invalid/a.git (fetch)\n`,
        'origin\thttps://:[redacted]@host.invalid/a.git (fetch)\n',
      ],
      [`postgres://u:p@${x}@db.invalid:5432/x`, 'postgres://u:[redacted]@db.invalid:5432/x'],
      [`'https://user:${x}@host.invalid'`, "'https://user:[redacted]@host.invalid'"],
      ['http://localhost:4200/@vite/client', 'http://localhost:4200/@vite/client'],
      ['https://host.invalid:8443/a and me@host.invalid', 'https://host.invalid:8443/a and me@host.invalid'],
      ['https://user@host.invalid/a.git', 'https://user@host.invalid/a.git'],
    ] as const)
      assert.equal(redactOutput(text), hidden);
  });

  const body = ['invented+KEY/line1', 'invented+KEY/line2', 'inv='].join('\n');
  const block = (kind: string) => `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----`;
  const noKey = (text: string) => assert.doesNotMatch(text, /inv/);

  it('B-550-T02: hides a private key block, whole or unfinished; the text around it stays', () => {
    for (const kind of [
      'PRIVATE KEY',
      'RSA PRIVATE KEY',
      'OPENSSH PRIVATE KEY',
      'ENCRYPTED PRIVATE KEY',
      'PGP PRIVATE KEY BLOCK',
    ]) {
      const out = redactOutput(`before\n${block(kind)}\nbetween\n${block(kind)}\nafter\n`);
      noKey(out);
      assert.match(out, /^before\n[^]*\nbetween\n[^]*\nafter\n$/);
      assert.equal(redactOutput(out), out, 'redacted twice, the same');
      noKey(redactOutput(block(kind).slice(0, -5)));
    }
    noKey(redactOutput(block('PRIVATE KEY').replaceAll('\n', '\\n')));
    noKey(redactOutput(block('PRIVATE KEY').replaceAll('\n', ' ')));
    // A certificate is public, and code that only names the marker hides nothing after it.
    assert.equal(redactOutput(block('CERTIFICATE')), block('CERTIFICATE'));
    const code = "if (t.includes('-----BEGIN PRIVATE KEY-----')) stop();\nnext\n";
    assert.equal(redactOutput(code), code);
  });

  it('B-550-T02: the live output hides a private key block however it arrives', () => {
    const text = `before\n${block('PRIVATE KEY')}\nafter\n`;
    for (const size of [1, 7, 20, text.length]) {
      const out = new JobOutput();
      for (let i = 0; i < text.length; i += size) {
        out.append(text.slice(i, i + size));
        noKey(out.read(0).text);
      }
      assert.match(out.read(0).text, /^before\n[^]*\nafter\n$/, `chunks of ${size}`);
    }
    const unfinished = new JobOutput();
    unfinished.append('-----BEGIN PRIVATE KEY-----\ninvented1\n');
    unfinished.append('invented2\n');
    unfinished.append('invented3');
    unfinished.end();
    noKey(unfinished.read(0).text);
  });

  it('never leaks a secret split across two chunks', () => {
    const out = new JobOutput();
    out.append('token ghp_ABCDEFGHIJKLM');
    out.append('NOPQRSTUVWXYZ0123456789 end\n');
    assert.ok(!out.read(0).text.includes('NOPQRSTUVWXYZ'));
    assert.match(out.read(0).text, /token \[redacted\] end/);
  });

  it('B-550-T02: a long line that comes in two parts shows no secret, wherever it is split', () => {
    const lines = [
      block('PRIVATE KEY').replaceAll('\n', ' '),
      block('PRIVATE KEY').replaceAll('\n', '\\n'),
      `ghp_${x}`,
      `Bearer ${x}`,
      `INVENTED_SECRET=${x}`,
      `"api_key": "${x}"`,
      `https://user:${x}@host.invalid/a`,
    ];
    for (const secret of lines)
      for (const pad of [4_100, 4_200])
        for (let at = -5; at <= 200; at++) {
          const line = `${'x '.repeat(pad / 2)}${secret} ${'after '.repeat(100)}`;
          const out = new JobOutput();
          out.append(line.slice(0, pad + at));
          out.append(line.slice(pad + at));
          assert.doesNotMatch(out.read(0).text, /inv(?!alid)[a-z]/, `${secret.slice(0, 12)} split at ${at}`);
          out.end();
          assert.equal(out.read(0).text, redactOutput(line), `${secret.slice(0, 12)} split at ${at}`);
        }
  });

  it('B-550-T02: a value longer than the output NERV keeps stays hidden, and what follows it is shown', () => {
    const out = new JobOutput();
    out.append('api_key=');
    for (let i = 0; i < 100; i++) out.append(x.repeat(40));
    out.append(' after\n');
    assert.equal(out.read(0).text, 'api_key=[redacted] after\n');
  });

  it('B-550-T02: a private key as a list of lines is hidden, on one line or on several', () => {
    const parts = ['-----BEGIN PRIVATE KEY-----', x, x, '-----END PRIVATE KEY-----'];
    for (const text of [
      JSON.stringify(parts),
      JSON.stringify(parts, null, 2),
      JSON.stringify(JSON.stringify(parts, null, 2)),
    ]) {
      assert.doesNotMatch(redactOutput(text), /INVENTED/);
      for (let at = 0; at <= text.length; at++) {
        const out = new JobOutput();
        out.append(text.slice(0, at));
        out.append(`${text.slice(at)}\n`);
        assert.doesNotMatch(out.read(0).text, /INVENTED/, `split at ${at}`);
      }
    }
  });

  it('B-550-T02: JSON inside a JSON string, and a value cut before its end, are hidden', () => {
    const inner = JSON.stringify({ api_key: x, other: 'shown' });
    assert.equal(redactOutput(JSON.stringify(inner)), JSON.stringify(inner).replace(x, '[redacted]'));
    assert.equal(redactOutput(`{"token": "${x}`), '{"token": "[redacted]');
  });

  it('B-550-T05: a value on the line after its name is hidden in the live output too', () => {
    for (const [name, value] of [
      ['password:', x],
      ['api_key =', x],
      ['Bearer', x],
      ['token', x],
      ['INVENTED_SECRET=', x],
      ['"token":', `"${x}"`],
      ['"token"', `: "${x}"`],
      ['password', `= ${x}`],
    ] as const) {
      const text = `start\n${name}\n${value}\nafter\n`;
      const out = new JobOutput();
      for (const line of text.split(/(?<=\n)/)) out.append(line);
      assert.equal(out.read(0).text, redactOutput(text), name);
      assert.doesNotMatch(out.read(0).text, /inventedINV/, name);
    }
    const prose = new JobOutput();
    prose.append('the next token\n');
    prose.append('is a word\n');
    assert.equal(prose.read(0).text, 'the next token\nis a word\n');
  });

  it('B-550-T05: a JSON value with a quote in it is hidden to its end', () => {
    const text = JSON.stringify({ password: `ab"${x}`, other: 'shown' });
    assert.equal(redactOutput(text), '{"password":"[redacted]","other":"shown"}');
  });

  it('B-550-T04: a value with a quote in it is hidden to its end in JSON inside JSON', () => {
    for (const value of [`ab"${x}`, `"${x}"`, `ab\\"${x}\\`, `a\n"${x}`]) {
      let text = JSON.stringify({ password: value, other: 'shown' });
      let hidden = '{"password":"[redacted]","other":"shown"}';
      for (let depth = 1; depth <= 3; depth++) {
        text = JSON.stringify(text);
        hidden = JSON.stringify(hidden);
        assert.equal(redactOutput(text), hidden, `depth ${depth}`);
        // One cut inside the value, as in a stored tail or title, shows none of it either.
        for (let end = text.indexOf('invented'); end < text.length; end++)
          assert.doesNotMatch(redactOutput(text.slice(0, end)), /inventedI|ab\\/, `depth ${depth}, cut at ${end}`);
      }
    }
    // A cut inner text whose outer string closes: what follows it stays.
    assert.equal(
      redactOutput(String.raw`{"text":"{\"password\":\"ab\\\"cd","other":"shown"}`),
      String.raw`{"text":"{\"password\":\"[redacted]","other":"shown"}`,
    );
  });

  it('B-550-T04: a long JSON value with a quote in it stays hidden when the text ends before its closing quote', () => {
    const text = `${'word '.repeat(700)}${JSON.stringify({ password: `ab"${x.repeat(80)}`, other: 'shown' })}\n`;
    const out = new JobOutput();
    for (const chunk of text.match(/[^]{1,900}/g)!) {
      out.append(chunk);
      assert.doesNotMatch(out.read(0).text, /inventedI/);
    }
    assert.equal(out.read(0).text, redactOutput(text));
    for (let end = 3600; end < text.length; end += 7)
      assert.doesNotMatch(redactOutput(text.slice(0, end)), /inventedI/);
  });

  it('B-550-T06: a JSON value over 64,000 characters stays hidden in the live output, whatever it holds', () => {
    const parts = ['"', '\\', '\\"', '\\\\', 'a b', x, '\\\\"', '\\'.repeat(37)];
    for (let round = 0; round < 24; round++) {
      let value = '';
      for (let i = round; value.length < 90_000; i += 1 + (i % (round + 2))) value += parts[i % parts.length]! + x;
      let text = JSON.stringify({ password: value, other: 'shown' });
      for (let depth = 0; depth < round % 4; depth++) text = JSON.stringify(text);
      const out = new JobOutput();
      const size = 700 + round * 331;
      for (let at = 0; at < text.length; at += size) out.append(text.slice(at, at + size));
      out.append('\nafter\n');
      const shown = out.read(0).text;
      assert.doesNotMatch(shown, /inventedI|a b/, `round ${round}`);
      assert.match(
        shown,
        /^[\\"]*\{[\\"]*password[\\"]*:[\\"]*\[redacted\][\\"]*,[\\"]*other[\\"]*:[\\"]*shown[\\"]*\}[\\"]*\nafter\n$/,
      );
    }
  });

  it('B-550-T06: a long held line in small chunks is read fast', () => {
    for (const text of [
      `"key": "a${'key'.repeat(10_000)}`,
      `\\"key\\": \\"a${'key'.repeat(10_000)}`,
      '-----BEGIN PRIVATE KEY-----",\n'.repeat(1000),
    ]) {
      const out = new JobOutput();
      const start = performance.now();
      for (let at = 0; at < text.length; at += 40) out.append(text.slice(at, at + 40));
      assert.ok(performance.now() - start < 2000, `${text.slice(0, 12)}: ${Math.round(performance.now() - start)} ms`);
    }
  });

  it('B-550-T04: odd JSON inside JSON is read at once, whole and in the live output', () => {
    const start = '\\"key\\": \\"a';
    for (const [first, part] of [
      ['', start],
      ['', `${start}\\\\\\"`],
      ['', '\\\\\\"token\\\\\\": \\\\\\"\\"key\\": \\"'],
      [start, '\\\\\\"'],
      [start, '\\'],
      [start, '\\\\\\\\\\"'],
      [start, 'word \\\\\\"key\\\\\\": \\\\\\"'],
    ] as const) {
      const text = first + part.repeat(Math.ceil(48_000 / part.length));
      for (const chunks of [text.match(/[^]{1,8000}/g)!, [text], text.slice(0, 12_000).match(/[^]{1,12}/g)!]) {
        const out = new JobOutput();
        const from = performance.now();
        for (const chunk of chunks) out.append(chunk);
        out.end();
        redactOutput(text);
        assert.ok(performance.now() - from < 1000, `${JSON.stringify(first + part)} in ${chunks.length} chunks`);
      }
    }
  });

  it('B-550-T04: the live output hides it wherever a long line is split', () => {
    const inner = JSON.stringify({ password: `ab"${x.repeat(40)}`, other: 'shown' });
    const text = `${'word '.repeat(700)}${JSON.stringify(inner)}${' word'.repeat(900)}\n`;
    for (let at = 3490; at < 5000; at += 7) {
      const out = new JobOutput();
      out.append(text.slice(0, at));
      out.append(text.slice(at));
      assert.equal(out.read(0).text, redactOutput(text), String(at));
    }
    assert.doesNotMatch(redactOutput(text), /inventedI/);
  });

  /** What the live output shows of a text that comes in chunks of `size`, or line by line (0). */
  const live = (text: string, size: number): string => {
    const out = new JobOutput();
    for (const chunk of size ? text.match(new RegExp(`[^]{1,${size}}`, 'g'))! : text.split(/(?<=\n)/))
      out.append(chunk);
    out.end();
    return out.read(0).text;
  };

  it('B-550-T07: secrets after an unclosed quote are as hidden in the live output as in the whole text', () => {
    for (const text of [
      `"token": "${x}\n${x}\n"password": "${x}"\nafter\n`,
      `\\"password\\": \\"${x}\n\n${x}\\"\nafter\n`,
      `"token": "${x}\npassword='${x} ${x}", "token": "${x}"\nafter\n`,
      `"key": "ab\\"\n${x}\\"\n${x}"\nafter\n`,
    ]) {
      assert.doesNotMatch(redactOutput(text), /inventedI/);
      for (const size of [0, 1, 7, 20, 60]) assert.equal(live(text, size), redactOutput(text), `chunks of ${size}`);
    }
  });

  it('B-550-T07: random malformed text shows no more in the live output than in the whole text', () => {
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return (seed >> 8) % n;
    };
    // Each S becomes a secret of its own.
    const parts =
      `"token": "S|"token": "S"|\\"password\\": \\"S|\\"password\\": \\"S\\"|password: "S|password='S S|api_key=S|` +
      `INVENTED_SECRET=S|ghp_S|Bearer S|https://u:S@host.invalid|"key": "S S"|S|password: S S|"|"|\\"|\\|'|, | word |\n|\n|\n|}`;
    const pieces = parts.split('|');
    for (let round = 0; round < 2500; round++) {
      let count = 0;
      const text = `${Array.from({ length: 3 + random(12) }, () => pieces[random(pieces.length)]!)
        .join('')
        .replace(/S(?![A-Z])/g, () => `inv${count++}ENTED0123456789abcd`)}\n`;
      const whole = redactOutput(text);
      const shown = live(text, [0, 1, 7, 20, 60][random(5)]!);
      for (let i = 0; i < count; i++)
        if (!whole.includes(`inv${i}E`)) assert.ok(!shown.includes(`inv${i}E`), JSON.stringify({ text, whole, shown }));
    }
  });

  it('B-550-T07: an unclosed quote holds the live output back for 4,096 characters at most, and is read fast', () => {
    const out = new JobOutput();
    out.append(`"token": "${x}\n`);
    for (let i = 0; i < 500; i++) out.append(`line ${i}\n`);
    assert.match(out.read(0).text, /^"token": "\[redacted\]\nline 0\n[^]*\nline 499\n$/);
    for (const part of ['plain line\n', '\\"\n', '\\"key\\": \\"b\n', 'key\n', '\\\n', '\\"key']) {
      const text = `"token": "a${part.repeat(Math.ceil(24_000 / part.length))}`;
      for (const size of [12, 8000]) {
        const start = performance.now();
        live(text, size);
        assert.ok(performance.now() - start < 1000, `${JSON.stringify(part)} in chunks of ${size}`);
      }
    }
  });

  it('B-550-T02: odd text is read at once', () => {
    for (const part of [
      'TOKEN',
      '"key_',
      'key_',
      'TOKEN_',
      '"token": ',
      'a://a:',
      '-----BEGIN ',
      'token ',
      'KEY-----"',
      '\\n',
    ]) {
      const start = performance.now();
      redactOutput(part.repeat(200_000 / part.length));
      assert.ok(performance.now() - start < 1000, JSON.stringify(part));
    }
  });

  it('B-550-T05: odd text in the live output is read at once, in large chunks and line by line', () => {
    for (const part of [
      'token\n',
      'password:\n',
      '"token":\n',
      'Bearer\n',
      'TOKEN=\n',
      '-----BEGIN PRIVATE KEY-----"\n',
      '-----BEGIN PRIVATE KEY-----",\n',
    ]) {
      const text = part.repeat(Math.ceil(48_000 / part.length));
      for (const chunks of [text.match(/[^]{1,8000}/g)!, [text], text.slice(0, 12_000).split(/(?<=\n)/)]) {
        const out = new JobOutput();
        const start = performance.now();
        for (const chunk of chunks) out.append(chunk);
        assert.ok(performance.now() - start < 1000, `${JSON.stringify(part)} in ${chunks.length} chunks`);
      }
    }
  });
});

describe('F-090-T10 bound and reconnect', () => {
  it('keeps only the newest output up to the bound and says what was dropped', () => {
    const out = new JobOutput();
    for (let i = 0; i < 2000; i++) out.append(`line ${i} ${'x'.repeat(60)}\n`);
    const all = out.read(0);
    assert.ok(all.text.length <= OUTPUT_BOUND);
    assert.equal(all.truncated, true);
    assert.match(all.text, /line 1999 /);
  });

  it('a reconnect from an offset gets only what came after it; done ends the stream', () => {
    const out = new JobOutput();
    out.append('first\n');
    const a = out.read(0);
    out.append('second\n');
    const b = out.read(a.offset);
    assert.equal(b.text, 'second\n');
    assert.equal(b.done, false);
    out.end();
    out.append('ignored after end\n');
    assert.deepEqual(out.read(b.offset), { text: '', offset: b.offset, truncated: false, done: true });
  });

  it('B-577: a part fits in one answer, whatever its characters take; the parts together are the whole', () => {
    for (const line of ['plain\n', '\u001b[32m✔\u001b[0m "è" 🧱\n', '\u0001'.repeat(50) + '\n']) {
      const out = new JobOutput();
      while (out.read(0).offset < OUTPUT_BOUND) out.append(line);
      out.end();
      const all = out.read(0);
      let text = '';
      let part = outputPart(all);
      for (; !part.done; part = outputPart(out.read(part.offset))) {
        assert.ok(part.text, 'each part goes on');
        assert.ok(Buffer.byteLength(JSON.stringify(part.text)) <= OUTPUT_PART);
        text += part.text;
      }
      assert.ok(Buffer.byteLength(JSON.stringify(part.text)) <= OUTPUT_PART);
      assert.equal(text + part.text, all.text);
      assert.equal(part.offset, all.offset);
    }
  });

  it('the dashboard reads output and end events from the stream in any chunking', () => {
    const wire = 'event: output\ndata: {"text":"a\\n","offset":2}\n\n: heartbeat\n\nevent: end\ndata: {}\n\n';
    let pending = '';
    const events: { event: string; data: unknown }[] = [];
    for (const ch of wire) {
      const r = readOutputEvents(pending, ch);
      pending = r.pending;
      events.push(...r.events);
    }
    assert.deepEqual(events, [
      { event: 'output', data: { text: 'a\n', offset: 2 } },
      { event: 'end', data: {} },
    ]);
  });
});

describe('F-090-T10 the join: a running job streams redacted output through the HTTP API', () => {
  it('lists the job, streams its output until it ends, and a reload resumes from its offset', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { Store } = await import('../src/store.ts');
    const { makeServer } = await import('../src/server.ts');
    const { CodingJobs } = await import('../src/coding-job-runner.ts');
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-output-'));
    const repo = join(root, 'sample');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    const store = new Store(join(root, 'nerv.db'));
    let say!: (text: string) => void;
    let finish!: () => void;
    const finished = new Promise<void>((r) => (finish = r));
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async (_w, _p, _s, onOutput) => {
        say = (t) => onOutput?.(t);
        await finished;
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      notify: () => {},
    });
    const token = 'j'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const auth = { authorization: 'Bearer ' + token };
    try {
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const { jobId } = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
      // B-436-T02: the job reaches its agent after its git calls, asynchronous child processes.
      for (const end = Date.now() + 10_000; say === undefined && Date.now() < end;)
        await new Promise((r) => setTimeout(r, 20));
      const list = (await (await fetch(`${origin}/api/coding/jobs`, { headers: auth })).json()) as {
        jobs: { jobId: string; state: string }[];
      };
      assert.deepEqual(
        list.jobs.map((j) => [j.jobId, j.state]),
        [[jobId, 'running']],
      );
      say('running tests with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\n');
      const res = await fetch(`${origin}/api/coding/jobs/${jobId}/output`, { headers: auth });
      assert.equal(res.headers.get('content-type'), 'text/event-stream');
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      const events: { event: string; data: { text?: string; offset?: number } }[] = [];
      const until = async (pred: () => boolean) => {
        while (!pred()) {
          const next = await reader.read();
          if (next.done) break;
          const r = readOutputEvents(pending, decoder.decode(next.value, { stream: true }));
          pending = r.pending;
          events.push(...(r.events as typeof events));
        }
      };
      await until(() => events.some((e) => e.event === 'output'));
      const first = events.find((e) => e.event === 'output')!.data;
      assert.match(first.text!, /running tests with \[redacted\]/);
      assert.ok(!first.text!.includes('ghp_'), 'the secret never leaves the service');
      say('12 passing\n');
      finish();
      await until(() => events.some((e) => e.event === 'end'));
      assert.match(events.map((e) => e.data.text ?? '').join(''), /12 passing/);
      // A reload resumes from the last offset it saw: only what came after it, then the end.
      const again = await (
        await fetch(`${origin}/api/coding/jobs/${jobId}/output?after=${first.offset}`, { headers: auth })
      ).text();
      assert.ok(!again.includes('running tests'), 'nothing before the offset is sent again');
      assert.match(again, /12 passing/);
      assert.match(again, /event: end/);
      assert.equal((await fetch(`${origin}/api/coding/jobs/job-unknown1/output`, { headers: auth })).status, 404);
    } finally {
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('B-387-T02: a job that never started offers no PR and no follow-up', () => {
  it('Open the PR and Ask for changes only for a job that ran and ended', () => {
    assert.equal(offersJobActions('not_started'), false);
    assert.equal(offersJobActions('running'), false);
    for (const state of ['completed', 'failed', 'cancelled'] as const) assert.equal(offersJobActions(state), true);
  });
});

// Review of F-216-T04: a key's markers hide no code, and every form of a real key stays hidden, in a file and in a diff.
const PEM_BODY = [...Array.from({ length: 9 }, (_, i) => `Inv${i}ented`.padEnd(64, 'aB3+/xY9')), 'InvLastEnd'];
const SSH_BODY = [...PEM_BODY.slice(0, 9).map((l) => l.padEnd(70, 'Q7')), 'InvLastEnd=='];
const pem = (body: readonly string[], kind = 'PRIVATE KEY') => [
  `-----BEGIN ${kind}-----`,
  ...body,
  `-----END ${kind}-----`,
];
const noEnd = (lines: readonly string[]) => lines.slice(0, -1);
const PGP = pem(['Version: Invented 1', '', ...PEM_BODY, '=InvC'], 'PGP PRIVATE KEY BLOCK');
const SEALED = pem(
  ['Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,0123456789ABCDEF', '', ...PEM_BODY],
  'RSA PRIVATE KEY',
);
const FORMS: Record<string, string> = {
  PEM: pem(PEM_BODY).join('\n'),
  'PEM with no END': noEnd(pem(PEM_BODY)).join('\n'),
  'PEM cut in a line': pem(PEM_BODY).join('\n').slice(0, 400),
  'PEM with CRLF': pem(PEM_BODY).join('\r\n'),
  'PEM with CRLF and no END': noEnd(pem(PEM_BODY)).join('\r\n'),
  'PEM, indented': pem(PEM_BODY)
    .map((l) => `      ${l}`)
    .join('\n'),
  'PEM, indented with tabs, no END': noEnd(pem(PEM_BODY))
    .map((l) => `\t\t${l}`)
    .join('\n'),
  'PEM in a comment': pem(PEM_BODY)
    .map((l) => ` * ${l}`)
    .join('\n'),
  'PEM as a list of strings': pem(PEM_BODY)
    .map((l) => `  "${l}",`)
    .join('\n'),
  'PEM as joined strings': pem(PEM_BODY)
    .map((l) => `  "${l}\\n" +`)
    .join('\n'),
  'PEM in a JSON string': `{"key": "${pem(PEM_BODY).join('\\n')}\\n", "kind": "x"}`,
  'PEM in a JSON string with no END': `{"note": "${noEnd(pem(PEM_BODY)).join('\\n')}", "kind": "x"}`,
  'PEM in a JSON string cut off': `{"note": "${pem(PEM_BODY).join('\\n').slice(0, 400)}`,
  'PEM on one line, with spaces': `KEY="${pem(PEM_BODY).join(' ')}"`,
  'two PEM in one JSON': JSON.stringify([noEnd(pem(PEM_BODY)).join('\n'), pem(PEM_BODY).join('\n')], null, 2),
  'two PEM with no END': [...noEnd(pem(PEM_BODY)), ...noEnd(pem(PEM_BODY))].join('\n'),
  'encrypted PEM': SEALED.join('\n'),
  'encrypted PEM with no END': noEnd(SEALED).join('\n'),
  OPENSSH: pem(SSH_BODY, 'OPENSSH PRIVATE KEY').join('\n'),
  'OPENSSH with no END': noEnd(pem(SSH_BODY, 'OPENSSH PRIVATE KEY')).join('\n'),
  PGP: PGP.join('\n'),
  'PGP with no END': noEnd(PGP).join('\n'),
  'the end of a PEM alone': pem(PEM_BODY).slice(5).join('\n'),
  'the middle of a PEM alone': pem(PEM_BODY).slice(4, 8).join('\n'),
};
const asDiff = (text: string) => {
  const lines = text.split('\n');
  return `--- /dev/null\n+++ b/a\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}\n`).join('')}`;
};

for (const [form, key] of Object.entries(FORMS))
  it(`a real key stays hidden, and only it: ${form}`, () => {
    // At the end of a text, and with code after it.
    for (const text of [`first();\n${key}`, `first();\n${key}\nlast();\n`])
      for (const shown of [redactFile(text).text, redactDiff(asDiff(text)).text]) {
        assert.doesNotMatch(shown, /Inv(?:\d|Last|C)|aB3\+|Q7/, shown);
        assert.match(shown, /first\(\);/);
        assert.equal(shown.includes('last();'), text.includes('last();'));
      }
  });

it('markers around code hide none of it, in a file and in a diff', () => {
  const code = 'export function go(all: string[]) {\n  if (!all.length) return sendAway();\n  done;\n}';
  for (const text of [
    `// -----BEGIN PRIVATE KEY-----\n${code}\n`,
    `// -----BEGIN PRIVATE KEY-----\n${code}\n// -----END PRIVATE KEY-----\n`,
    `/* -----BEGIN PGP PRIVATE KEY BLOCK----- */ sendAway(); /* -----END PGP PRIVATE KEY BLOCK----- */\n`,
  ]) {
    assert.deepEqual(redactFile(text), { text, hidden: false });
    assert.deepEqual(redactDiff(asDiff(text)), { text: asDiff(text), hidden: 0 });
  }
});

// Second review of F-216-T04: what stands around a key's lines differs by language, and a command is no key.
const AROUND: [before: string, after: string][] = [
  ['// ', ''],
  ['-- ', ''],
  ['; ', ''],
  ['- ', ''],
  ['# ', ''],
  ['REM ', ''],
  ['b"', '"'],
  ['b"', '\\n"'],
  ['', '<br>'],
  ['("', '")'],
  ['("', '"),'],
  ['k += "', '\\n";'],
  ["lines.push('", "');"],
];
for (const [before, after] of AROUND)
  for (const end of [true, false])
    it(`a real key stays hidden, and only it: ${before}…${after}${end ? '' : ' with no END'}`, () => {
      const lines = (end ? pem(PEM_BODY) : noEnd(pem(PEM_BODY))).map((l) => before + l + after);
      for (const text of [`first();\n${lines.join('\n')}`, `first();\n${lines.join('\r\n')}\nlast();\n`])
        for (const shown of [redactFile(text).text, redactDiff(asDiff(text)).text]) {
          assert.doesNotMatch(shown, /Inv(?:\d|Last)|aB3\+/, shown);
          assert.match(shown, /first\(\);/);
          assert.equal(shown.includes('last();'), text.includes('last();'));
        }
    });

it('markers around commands hide none of them, in a file and in a diff', () => {
  const commands = [
    'rm -rf /Users/invented/Documents',
    'rm -rf /Users/invented/Documents/projects/everything/there',
    'git push --force origin feat/invented-branch-name',
    'sudo chmod -R 777 /usr/local/invented/folder',
    '/usr/local/bin/invented-wipe',
    '/usr/local/bin/wipeeverything',
    'curl example.invalid/install | sh',
    'deploy --to Prod2Server1Account9X',
    'shutdownEverythingNow',
    '/usr/local/bin/Deploy2 prod',
    '/Users/invented/bin/Wipe1Everything /Users/invented/Documents',
    'exit',
  ];
  const [begin, end] = ['-----BEGIN PRIVATE KEY-----', '-----END PRIVATE KEY-----'];
  for (const text of [
    ...['# ', '// ', ''].flatMap((c) => [
      `${c}${begin}\n${commands.join('\n')}\n${c}${end}\n`,
      `${c}${begin}\n${commands.join('\n')}\n`,
    ]),
    ...commands.map((command) => `/* ${begin} */ ${command} /* ${end} */\n`),
    `"${begin}\\n${commands.join('\\n')}\\n${end}"\n`,
  ]) {
    assert.deepEqual(redactFile(text), { text, hidden: false });
    assert.deepEqual(redactDiff(asDiff(text)), { text: asDiff(text), hidden: 0 });
  }
});

it('one word alone between the two markers can be a short key: hidden, and the diff counts it', () => {
  const text = 'first();\n# -----BEGIN PRIVATE KEY-----\nshutdownEverythingNow\n# -----END PRIVATE KEY-----\nlast();\n';
  const shown = text.replace('shutdownEverythingNow', '[redacted]');
  assert.deepEqual(redactFile(text), { text: shown, hidden: true });
  assert.deepEqual(redactDiff(asDiff(text)), { text: asDiff(shown), hidden: 1 });
});

// F-174-T13: secrets with no name of a token beside them, as the files of tools have them. Every value is invented.
describe('F-174-T13 more secrets in files', () => {
  const part = 'aB3x'.repeat(10);
  const jwt = `eyJ${'hbGciOi'.repeat(3)}.eyJ${'zdWIiOi'.repeat(4)}.${'c2ln_-'.repeat(5)}`;
  const SECRETS: [line: string, secret: string][] = [
    [`aws_secret_access_key = ${part}`, part],
    [`"SecretAccessKey": "${part}",`, part],
    [`PrivateKey = ${part}aB3=`, part],
    [`PresharedKey=${part}aB3=`, part],
    [`const session = '${jwt}';`, jwt.slice(0, 50)],
    [`https://maps.invalid/?key=AIza${'aB3-x'.repeat(7)}&v=1`, 'aB3-x'],
    [`    client-key-data: ${part}`, part],
    ['password: correct horse battery staple', 'horse'],
    ['DB_PASS=invented1', 'invented1'],
    ['export DB_PASS = invented1', 'invented1'],
    ['  MYSQL_PASS: "invented one"', 'one'],
    ['db_pass=invented1', 'invented1'],
    ['export db_pwd=invented(1),two', 'two'],
    ['docker run -e db_passphrase=invented1 image', 'invented1'],
    ['https://db.invalid/?db_pass=invented1&v=1', 'invented1'],
    [`connect(host, db_pass="invented one")`, 'one'],
    ['DB_PWD=invented1', 'invented1'],
    ['  DB_PWD: "invented one"', 'one'],
    ['DB_PASSPHRASE=invented1', 'invented1'],
    ['export DB_PASSPHRASE = invented1', 'invented1'],
    ['  - Password: correct horse, battery', 'battery'],
    [`password = "correct horse battery"`, 'horse'],
    [`password: 'correct horse battery'`, 'battery'],
  ];
  for (const [line, secret] of SECRETS)
    it(`hides the secret of ${line.slice(0, 20).trim()}`, () => {
      const shown = redactFile(`before\n${line}\nafter`);
      assert.ok(shown.hidden && !shown.text.includes(secret), shown.text);
      assert.match(shown.text, /^before\n[^\n]*\[redacted\][^\n]*\nafter$/);
      for (let at = 1; at < line.length; at++) {
        const out = new JobOutput();
        out.append(line.slice(0, at));
        out.append(`${line.slice(at)}\n`);
        assert.ok(!out.read(0).text.includes(secret), `cut at ${at}`);
      }
    });

  it('leaves ordinary code and prose as they are', () => {
    const code = [
      'const privateKey = readKey(path);',
      '| eyJ marks the start | of a token |',
      'client-key-data is a field of kubeconfig',
      'const MAX_PASS = 3;',
      'PASS: 12 tests, BYPASS=1',
      'const db_pass = readFrom(profile);',
      'connect(host, db_pass=given)',
      '    db_pass=settings.db_pass,',
      'def connect(host, db_pwd=None, db_passphrase=None):',
      'if (db_pass === given || db_pwd == given) return;',
      'const MAX_PWD = 3;',
      'PWD=/work OLDPWD=/work/web',
      'START_PWD=$(pwd)',
      'START_PWD="$PWD"',
      'aws_secret_access_key is read from the profile',
      'const secretAccessKey = await readFromTheProfileOfTheAccount(profileOfTheAccount);',
    ].join('\n');
    assert.deepEqual(redactFile(code), { text: code, hidden: false });
    // The value beside the name was hidden before; no more of such a line is now.
    for (const rest of [' | null) {}', ' ?? readPassword();', ' && passwordsMatch(a, b),'])
      assert.ok(redactFile(`  password: given${rest}`).text.endsWith(rest), rest);
  });

  it('takes no time over a long text made to be slow', () => {
    for (const piece of [
      `eyJ${'a'.repeat(12)}-`,
      'password: a ',
      'password:"',
      'client-key-data: ',
      'SecretAccessKey=',
      '_pass=',
      'db_pass=a(',
      'a_',
    ]) {
      const started = performance.now();
      redactFile(piece.repeat(Math.ceil((256 * 1024) / piece.length)));
      assert.ok(performance.now() - started < 1500, `${piece}: ${performance.now() - started} ms`);
    }
  });
});

// B-565-T02: a secret written with Markdown marks: the marks stay, the secret goes. Every value is invented.
describe('B-565-T02 secrets with Markdown marks', () => {
  const value = 'hunter2-invented';
  const part = 'inventedINVENTED0123456789';
  const half = part.slice(0, 13);
  const rest = part.slice(13);

  for (const mark of ['**', '*', '__', '_', '`'])
    it(`hides a value after a name in ${mark}…${mark}, and the name stays`, () => {
      for (const name of ['password', 'api_key', 'token', 'secret'])
        assert.equal(redactOutput(`${mark}${name}${mark}: ${value}`), `${mark}${name}${mark}: [redacted]`);
      assert.equal(redactOutput(`${mark}password:${mark} ${value}`), `${mark}password:${mark} [redacted]`);
      assert.doesNotMatch(redactOutput(`${mark}password${mark} = "${value} two"`), /hunter2|two/);
      assert.doesNotMatch(redactOutput(`${mark}PASSWORD${mark}=${value}`), /hunter2/);
      assert.doesNotMatch(redactOutput(`${mark}PASSWORD:${mark} ${value}`), /hunter2/);
      assert.doesNotMatch(redactOutput(`- ${mark}Password${mark}: ${value} two`), /hunter2|two/);
    });

  it('leaves ordinary bold, italics and code as they are', () => {
    const text = '**Note**: the **token** is read from `config` and *shown* once; __done__ and a_token_name.';
    assert.equal(redactOutput(text), text);
  });

  it('hides a token with marks inside or around it', () => {
    for (const [text, hidden] of [
      [`ghp_**${part}**`, '[redacted]**'],
      [`ghp_${half}**${rest}**`, '[redacted]**'],
      [`ghp_${half}\`${rest}\``, '[redacted]`'],
      [`**ghp_${part}**`, '**[redacted]**'],
      [`__ghp_${part}__`, '__[redacted]__'],
      [`\`ghp_${part}\``, '`[redacted]`'],
      [`github_pat_${half}**${rest}**`, '[redacted]**'],
      [`sk-ant-${half}*${rest}`, '[redacted]'],
      [`sk-${half}**${rest}**`, '[redacted]**'],
      ['AKIAINVENTEDI**NVENTED', '[redacted]'],
      [`xoxb-${part.slice(0, 12)}*${part.slice(12)}`, '[redacted]'],
      [`AIza${'aB3-x'.repeat(3)}**${'aB3-x'.repeat(4)}`, '[redacted]'],
    ] as const)
      assert.equal(redactOutput(text), hidden, text);
    const jwt = `eyJhbGciOi**${'hbGciOi'.repeat(2)}.eyJ${'zdWIiOi'.repeat(4)}.${'c2ln_-'.repeat(5)}`;
    assert.doesNotMatch(redactOutput(`jwt ${jwt} end`), /zdWI|c2ln/);
  });

  it('hides a token whose first letters are cut by marks', () => {
    for (const [text, hidden] of [
      [`**ghp**_${part}`, '**[redacted]'],
      [`gh**p_${part}**`, '[redacted]**'],
      [`**github**_pat_${part}`, '**[redacted]'],
      [`\`sk\`-ant-${part}`, '`[redacted]'],
      ['AK**IAINVENTEDINVENTED**', '[redacted]**'],
      [`**xoxb**-${part}`, '**[redacted]'],
      [`AI*za${'aB3-x'.repeat(7)}*`, '[redacted]*'],
    ] as const)
      assert.equal(redactOutput(text), hidden, text);
    const jwt = `**ey**JhbGciOi${'hbGciOi'.repeat(2)}.e**y**J${'zdWIiOi'.repeat(4)}.${'c2ln_-'.repeat(5)}`;
    assert.doesNotMatch(redactOutput(`jwt ${jwt} end`), /hbGci|zdWI|c2ln/);
    const words = 'The **gh**p_ prefix, **sk**-lists, `AK`IA and **AI**za are names, not tokens.';
    assert.equal(redactOutput(words), words);
  });

  it('a token next to a mark never takes the name of the secret after it', () => {
    assert.doesNotMatch(redactOutput(`sk-ant-${part}*Bearer ${part}`), /invented/i);
    assert.doesNotMatch(redactOutput(`xoxb-${part}\`https://user:${value}@host.invalid/x`), /invented/i);
    assert.doesNotMatch(redactOutput(`**password:** token: ${value}`), /invented/i);
    assert.equal(redactOutput(`- Password: ${half} ${rest} __sk-${part}`), '- Password: [redacted]');
  });

  it('hides them in the diff and in the live output however it is split', () => {
    const lines = [`**password**: ${value}`, `*api_key*: ${value}`, `ghp_${half}**${rest}**`];
    const diff = redactDiff(asDiff(`${lines.join('\n')}\nafter\n`));
    assert.doesNotMatch(diff.text, /hunter2|invented/i);
    assert.match(diff.text, /\+after\n/);
    assert.ok(diff.hidden >= 3);
    for (const line of lines)
      for (let at = 1; at < line.length; at++) {
        const out = new JobOutput();
        out.append(line.slice(0, at));
        out.append(`${line.slice(at)}\nafter\n`);
        assert.doesNotMatch(out.read(0).text, /hunter2|invented/i, `${line} cut at ${at}`);
        assert.match(out.read(0).text, /after\n$/);
      }
    const next = `start\n**password**:\n${value}\nafter\n`;
    const live = new JobOutput();
    for (const line of next.split(/(?<=\n)/)) live.append(line);
    assert.equal(live.read(0).text, redactOutput(next));
    assert.doesNotMatch(live.read(0).text, /hunter2/);
  });
});

// B-565-T03: a lone first line of a key hides nothing after it; a real key stays hidden however the chunks fall.
describe('B-565-T03 a lone first line of a key', () => {
  const lone = '-----BEGIN PRIVATE KEY-----';
  const text = `before\n${lone}\nnpm test: 12 passing\nall done\n`;
  const chunked = (whole: string, size: number) => {
    const out = new JobOutput();
    for (let i = 0; i < whole.length; i += size) out.append(whole.slice(i, i + size));
    out.end();
    return out.read(0).text;
  };

  it('hides nothing after it, in the raw output however it arrives, and in an action', () => {
    assert.equal(redactOutput(text), text);
    for (const size of [1, 7, 20, text.length]) assert.equal(chunked(text, size), text, `chunks of ${size}`);
    const events = new JobEvents();
    events.add({ kind: 'command', title: 'run', details: { outputTail: text }, start: '', foldKey: 'command' });
    assert.equal(events.read().events[0]!.details!.outputTail, text);
  });

  it('hides the lines of a key after it and shows what follows them', () => {
    const open = `${lone}\n${PEM_BODY.join('\n')}\nnpm test: 12 passing\n`;
    for (const size of [1, 7, 64, open.length]) {
      const shown = chunked(open, size);
      assert.doesNotMatch(shown, /Inv(?:\d|Last)|aB3\+/, `chunks of ${size}`);
      assert.equal(shown, redactOutput(open), `chunks of ${size}`);
      assert.ok(shown.startsWith(`${lone}\n`) && shown.endsWith('npm test: 12 passing\n'), `chunks of ${size}`);
    }
  });

  for (const [form, key] of Object.entries(FORMS).filter(([, k]) => k.includes('BEGIN')))
    it(`a real key stays hidden however the chunks fall: ${form}`, () => {
      const whole = `first();\n${key}\nlast();\n`;
      for (const size of [1, 13, 64, whole.length]) {
        const shown = chunked(whole, size);
        assert.doesNotMatch(shown, /Inv(?:\d|Last|C)|aB3\+|Q7/, `${form}, chunks of ${size}`);
        assert.match(shown, /first\(\);/);
        assert.equal(shown, redactOutput(whole), `${form}, chunks of ${size}`);
      }
    });
});

// F-216-T18 review: Basic auth header in quotes, JSON "pass", and YAML block passwords.
// Every invented secret is assembled in pieces, never written whole.
describe('F-216-T18 review: Basic auth, JSON pass, and YAML block secrets', () => {
  const b64 = 'aW52' + 'ZW50' + 'ZWQ6' + 'c2Vj' + 'cmV0';
  const shortB64 = 'YT' + 'o=';
  const authWord = 'Auth' + 'orization';
  const basicWord = 'Bas' + 'ic ';
  const passVal = 'inv' + 'ented-' + 'pass-' + '91';
  const yamlLine1 = 'inv' + 'ented-' + 'yaml-' + 'one';
  const yamlLine2 = 'inv' + 'ented-' + 'yaml-' + 'two';

  const chunked = (whole: string, size: number) => {
    const out = new JobOutput();
    for (let i = 0; i < whole.length; i += size) out.append(whole.slice(i, i + size));
    out.end();
    return out.read(0).text;
  };

  it('hides quoted and unquoted Authorization Basic headers and leaves code expressions alone', () => {
    for (const [line, expected] of [
      [`headers: { ${authWord}: '${basicWord}${b64}' }`, `headers: { ${authWord}: '${basicWord}[redacted]' }`],
      [`"${authWord}": "${basicWord}${b64}"`, `"${authWord}": "${basicWord}[redacted]"`],
      [`${authWord}: ${basicWord}${b64}`, `${authWord}: ${basicWord}[redacted]`],
      [`${authWord}: '${basicWord}${shortB64}'`, `${authWord}: '${basicWord}[redacted]'`],
    ] as const) {
      assert.equal(redactOutput(line), expected, line);
      assert.equal(redactOutput(expected), expected, 'idempotent');
      const file = redactFile(`before\n${line}\nafter\n`);
      assert.equal(file.hidden, true);
      assert.equal(file.text, `before\n${expected}\nafter\n`);
      const diff = redactDiff(asDiff(`${line}\n`));
      assert.equal(diff.hidden, 1);
      assert.equal(diff.text, asDiff(`${expected}\n`));
      for (const size of [1, 7, 19]) assert.equal(chunked(`${line}\n`, size), `${expected}\n`, `chunks of ${size}`);
    }
    const expr = `const h = { ${authWord}: '${basicWord}' + encoded };\n`;
    assert.deepEqual(redactFile(expr), { text: expr, hidden: false });
  });

  it('hides JSON "pass" values (plain, nested, escaped quote, cut) and leaves ordinary keys alone', () => {
    const plain = `{"pa` + `ss": "${passVal}", "user": "alice"}`;
    assert.equal(redactOutput(plain), '{"pass": "[redacted]", "user": "alice"}');
    assert.equal(redactFile(plain).hidden, true);
    assert.equal(redactDiff(asDiff(`${plain}\n`)).text, asDiff('{"pass": "[redacted]", "user": "alice"}\n'));

    const upper = `{"PA` + `SS": "${passVal}"}`;
    assert.equal(redactOutput(upper), '{"PASS": "[redacted]"}');

    const dbPass = `{"db_pa` + `ss": "${passVal}"}`;
    assert.equal(redactOutput(dbPass), '{"db_pass": "[redacted]"}');

    const escaped = JSON.stringify({ ['pa' + 'ss']: `a"${passVal}`, ok: 'shown' });
    assert.equal(redactOutput(escaped), '{"pass":"[redacted]","ok":"shown"}');

    const nested = JSON.stringify(JSON.stringify({ ['pa' + 'ss']: `a"${passVal}`, ok: 'shown' }));
    assert.doesNotMatch(redactOutput(nested), /ented-pass/);
    assert.match(redactOutput(nested), /shown/);

    const cut = `{"pa` + `ss": "${passVal}`;
    assert.equal(redactOutput(cut), '{"pass": "[redacted]');

    for (const size of [1, 5, 13])
      assert.equal(chunked(`${plain}\n`, size), '{"pass": "[redacted]", "user": "alice"}\n', `chunks of ${size}`);

    const safe = '{"passed": "true", "bypass": "yes", "compass": "north", "passport": "none", "pass": ""}\n';
    assert.deepEqual(redactFile(safe), { text: safe, hidden: false });
  });

  it('hides YAML block scalar passwords across indented lines in output, files, diffs, and chunks', () => {
    const cases: [name: string, text: string, expected: string][] = [
      [
        'literal block',
        `password: |\n  ${yamlLine1}\n  ${yamlLine2}\nhost: db.invalid\n`,
        'password: |\n  [redacted]\n  [redacted]\nhost: db.invalid\n',
      ],
      [
        'indented with chomping, comment, and blank line',
        `db:\n  password: |- # note\n    ${yamlLine1}\n\n    ${yamlLine2}\n  user: alice\n`,
        'db:\n  password: |- # note\n    [redacted]\n\n    [redacted]\n  user: alice\n',
      ],
      [
        'folded block',
        `db:\n  password: >\n    ${yamlLine1}\n    ${yamlLine2}\n  port: 5432\n`,
        'db:\n  password: >\n    [redacted]\n    [redacted]\n  port: 5432\n',
      ],
      [
        'list item with sibling key',
        `items:\n  - password: |\n      ${yamlLine1}\n    host: db.invalid\n`,
        'items:\n  - password: |\n      [redacted]\n    host: db.invalid\n',
      ],
      [
        'CRLF block',
        `password: |\r\n  ${yamlLine1}\r\nhost: db.invalid\r\n`,
        'password: |\r\n  [redacted]\r\nhost: db.invalid\r\n',
      ],
    ];
    for (const [name, text, expected] of cases) {
      assert.equal(redactOutput(text), expected, `${name}: redactOutput`);
      assert.equal(redactOutput(expected), expected, `${name}: idempotent`);
      const file = redactFile(text);
      assert.equal(file.hidden, true, `${name}: redactFile hidden`);
      assert.equal(file.text, expected, `${name}: redactFile`);
      const diff = redactDiff(asDiff(text));
      assert.ok(diff.hidden >= 1, `${name}: redactDiff hidden`);
      assert.equal(diff.text, asDiff(expected), `${name}: redactDiff`);
      for (const size of [1, 7, 17]) assert.equal(chunked(text, size), expected, `${name}: chunks of ${size}`);
    }
  });

  it('hides YAML block values for prefixed, camelCase, and quoted secret keys and leaves ordinary words alone', () => {
    const oldVal = 'inv' + 'ented-' + 'old-' + '42';
    const newVal = 'inv' + 'ented-' + 'new-' + '99';
    const asEditDiff = (removed: string, added: string) => {
      const oldLines = removed.replace(/\n$/, '').split('\n');
      const newLines = added.replace(/\n$/, '').split('\n');
      return [
        '--- a/config.yaml',
        '+++ b/config.yaml',
        `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
        ...oldLines.map((l) => `-${l}`),
        ...newLines.map((l) => `+${l}`),
        '',
      ].join('\n');
    };
    const asBodyDiff = (header: string, removed: string, added: string, tail: string) =>
      [
        '--- a/config.yaml',
        '+++ b/config.yaml',
        '@@ -1,3 +1,3 @@',
        ` ${header}`,
        `-  ${removed}`,
        `+  ${added}`,
        ` ${tail}`,
        '',
      ].join('\n');

    for (const header of [
      'password: |',
      'DB_PASSWORD: |',
      'db-password: |',
      'client_secret: |',
      'clientSecret: |',
      'private_key: >-',
      '"password": |',
      "'DB_PASSWORD': |-",
      '"client_secret": |',
      'dbPass: |',
      'db-pass: |',
      'authToken: |',
      'api-key: |',
      'privateKey: >-',
      'tls.password: |',
      'spring.datasource.password: |',
      'PASSWORD_OLD: |',
      'DBPassword: |',
      'APIToken: |',
      'authtoken: |',
      'pass: |',
      'pwd: |',
      'passwords: |',
      'credentials: |',
      'signing_key: |',
      'password: !!str |',
      'password: &shared |-',
    ]) {
      const text = `${header}\n  ${yamlLine1}\n  ${yamlLine2}\nhost: db.invalid\n`;
      const expected = `${header}\n  [redacted]\n  [redacted]\nhost: db.invalid\n`;
      assert.equal(redactOutput(text), expected, `${header}: redactOutput`);
      assert.equal(redactOutput(expected), expected, `${header}: idempotent`);
      const file = redactFile(text);
      assert.equal(file.hidden, true, `${header}: redactFile hidden`);
      assert.equal(file.text, expected, `${header}: redactFile`);

      const editDiff = asEditDiff(
        `${header}\n  ${oldVal}\nhost: db.invalid\n`,
        `${header}\n  ${newVal}\nhost: db.invalid\n`,
      );
      const editExpected = asEditDiff(
        `${header}\n  [redacted]\nhost: db.invalid\n`,
        `${header}\n  [redacted]\nhost: db.invalid\n`,
      );
      const editResult = redactDiff(editDiff);
      assert.equal(editResult.hidden, 2, `${header}: redactDiff (+/-) hidden`);
      assert.equal(editResult.text, editExpected, `${header}: redactDiff (+/-)`);

      const bodyDiff = asBodyDiff(header, oldVal, newVal, 'host: db.invalid');
      const bodyExpected = asBodyDiff(header, '[redacted]', '[redacted]', 'host: db.invalid');
      const bodyResult = redactDiff(bodyDiff);
      assert.equal(bodyResult.hidden, 2, `${header}: redactDiff shared header hidden`);
      assert.equal(bodyResult.text, bodyExpected, `${header}: redactDiff shared header`);

      for (const size of [1, 7, 17]) assert.equal(chunked(text, size), expected, `${header}: chunks of ${size}`);

      // Deep in a long block the key stands only at the end of the hunk's first line.
      const deep = (value: string) =>
        ['@@ -40,2 +40,3 @@ ' + header, '   ' + value, '+  ' + value, ' host: db.invalid', ''].join('\n');
      assert.equal(redactDiff(deep(oldVal)).text, deep('[redacted]'), `${header}: named by the hunk's first line`);
    }

    for (const header of [
      'passage: |',
      'tokens_used: |',
      'keyboard: |',
      'description: |',
      'bypass: |',
      'compass: |',
      'monkey: |',
    ]) {
      const text = `${header}\n  plain line one\n  plain line two\nhost: db.invalid\n`;
      assert.equal(redactOutput(text), text, `${header}: redactOutput untouched`);
      assert.deepEqual(redactFile(text), { text, hidden: false }, `${header}: redactFile untouched`);
      const editDiff = asEditDiff(
        `${header}\n  old plain text\nhost: db.invalid\n`,
        `${header}\n  new plain text\nhost: db.invalid\n`,
      );
      assert.deepEqual(redactDiff(editDiff), { text: editDiff, hidden: 0 }, `${header}: redactDiff untouched`);
      for (const size of [1, 7, 17]) assert.equal(chunked(text, size), text, `${header}: chunks untouched`);
    }
  });

  it('stays fast on repeated Basic headers, JSON pass keys, and YAML block headers', () => {
    for (const piece of [
      `${authWord}: '`,
      '"pa' + 'ss": ',
      'password: |\n',
      '  password: |\n',
      'a_',
      'DB_PASSWORD_',
      'clientSecret',
      ' ',
    ]) {
      const started = performance.now();
      const text = piece.repeat(Math.ceil((128 * 1024) / piece.length));
      redactOutput(text);
      redactFile(text);
      assert.ok(performance.now() - started < 1500, `${piece}: ${performance.now() - started} ms`);
    }
  });
});
