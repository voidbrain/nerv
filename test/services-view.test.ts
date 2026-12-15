// F-165-T02: the outside services card's rows and words, Italian and English. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { servicesView } from '../src/services-view.ts';

const body = {
  services: [
    {
      id: 'github',
      name: 'GitHub',
      state: 'major',
      description: 'Major System Outage',
      incident: { title: 'Invented incident', url: 'https://stspg.io/x' },
      page: 'https://www.githubstatus.com/',
    },
    { id: 'npm', name: 'npm', state: 'unknown', description: null, incident: null, page: 'https://status.npmjs.org/' },
    { id: 'odd', name: 'Odd', state: 'weird', incident: { title: 'x', url: 'javascript:x' }, page: 'http://plain' },
  ],
  noStatusPage: ['Google', 'Telegram'],
};

test('each service is a row with its state in words and a tone, its incident and its page; only https links', () => {
  const v = servicesView(body, 'en');
  assert.deepEqual(
    v.rows.map((r) => [r.name, r.state, r.tone, r.summary, r.incident?.url ?? null, r.page]),
    [
      [
        'GitHub',
        'major outage',
        'danger',
        'Major System Outage',
        'https://stspg.io/x',
        'https://www.githubstatus.com/',
      ],
      ['npm', 'unknown', 'neutral', 'no answer from its status page', null, 'https://status.npmjs.org/'],
      ['Odd', 'unknown', 'neutral', 'no answer from its status page', null, ''],
    ],
  );
  assert.equal(v.sub, '1 with problems');
  assert.equal(v.noPage, 'No public status page: Google, Telegram.');
});

test('in Italian', () => {
  const v = servicesView(body, 'it');
  assert.equal(v.rows[0]!.state, 'disservizio grave');
  assert.equal(v.sub, '1 con problemi');
  assert.equal(v.noPage, 'Nessuna pagina di stato pubblica: Google, Telegram.');
  assert.equal(servicesView({ services: [] }, 'it').sub, 'tutto ok');
  assert.deepEqual(servicesView(null, 'en').rows, []);
});
