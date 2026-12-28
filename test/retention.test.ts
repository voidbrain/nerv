import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store.ts';
import { pruneDue, pruneRetention, RETENTION } from '../src/retention.ts';

// F-137-T03: the daily prune keeps each table within the limit the owner chose in F-137-T02 (option A everywhere).
// A fake clock fixes "now"; each test puts one row past its limit, one inside it and, where a running job could still
// need the row, one that is past the limit but unfinished.
const NOW = new Date('2031-06-15T03:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const fixture = () => {
  const store = new Store(':memory:');
  const db = store.db;
  const count = (sql: string, ...args: (string | number)[]) =>
    Number((db.prepare(`SELECT count(*) AS n FROM ${sql}`).get(...args) as { n: number }).n);
  const sortie = (id: string, closed: string | null, created = ago(400)) =>
    db
      .prepare(
        "INSERT INTO sorties(id,source,title,trust,status,created,closed) VALUES(?,'owner','Buy flour','trusted',?,?,?)",
      )
      .run(id, closed ? 'closed' : 'open', created, closed);
  const prune = () => pruneRetention(db, NOW);
  return { store, db, count, sortie, prune };
};

test('the limits are the owner’s option A', () => {
  assert.equal(RETENTION.ledgerDays, 90);
  assert.equal(RETENTION.episodeDays, 365);
});

test('events: the payload of a sortie closed over 90 days ago is dropped, kind and time kept; an open sortie keeps all', async () => {
  const f = fixture();
  f.sortie('old', ago(100));
  f.sortie('recent', ago(10));
  f.sortie('running', null);
  for (const id of ['old', 'recent', 'running'])
    f.db
      .prepare(
        'INSERT INTO events(sortie_id,kind,payload,created) VALUES(?,\'action.done\',\'{"result":"mail text"}\',?)',
      )
      .run(id, ago(100));
  await f.prune();
  const rows = f.db.prepare('SELECT sortie_id AS id, kind, payload, created FROM events ORDER BY sequence').all();
  assert.deepEqual({ ...rows[0] }, { id: 'old', kind: 'action.done', payload: '{"result":"…"}', created: ago(100) });
  assert.equal(rows[1]!.payload, '{"result":"mail text"}');
  assert.equal(rows[2]!.payload, '{"result":"mail text"}');
  assert.throws(() => f.db.prepare("UPDATE events SET payload='x'").run(), /append-only/, 'events stay append-only');
});

test('sorties: the title of a sortie closed over 90 days ago is blanked', async () => {
  const f = fixture();
  f.sortie('old', ago(100));
  f.sortie('recent', ago(10));
  f.sortie('running', null);
  await f.prune();
  const title = (id: string) =>
    (f.db.prepare('SELECT title FROM sorties WHERE id=?').get(id) as { title: string }).title;
  assert.equal(title('old'), '');
  assert.equal(title('recent'), 'Buy flour');
  assert.equal(title('running'), 'Buy flour');
});

test('actions and approvals: tool arguments and card text of a sortie closed over 90 days ago are dropped', async () => {
  const f = fixture();
  f.sortie('old', ago(100));
  f.sortie('running', null);
  for (const id of ['old', 'running']) {
    f.db
      .prepare(
        "INSERT INTO actions(id,sortie_id,tool,args,ballot,created) VALUES(?,?,'gmail.read','{\"q\":\"x\"}','allow',?)",
      )
      .run('a-' + id, id, ago(100));
    f.db
      .prepare(
        'INSERT INTO approvals(id,action_id,card,expires,decision) VALUES(?,?,\'{"reason":"Card text"}\',?,\'approve\')',
      )
      .run('p-' + id, 'a-' + id, ago(99));
  }
  await f.prune();
  const one = (sql: string, id: string) => Object.values(f.db.prepare(sql).get(id) as object)[0];
  assert.equal(one('SELECT args FROM actions WHERE id=?', 'a-old'), '{"q":"…","expired":true}');
  assert.equal(one('SELECT args FROM actions WHERE id=?', 'a-running'), '{"q":"x"}');
  assert.equal(one('SELECT card FROM approvals WHERE id=?', 'p-old'), '{"reason":"…"}');
  assert.equal(one('SELECT card FROM approvals WHERE id=?', 'p-running'), '{"reason":"Card text"}');
});

test('episodes: a summary over a year old loses its words everywhere and keeps its row with its requests; the newest one stays whole', async () => {
  const f = fixture();
  const add = (id: string, days: number, summary = 'we talked', exchanges = 1) => {
    f.db
      .prepare(
        'INSERT INTO episodes(id,since,until,summary,exchanges,proposed,created,requests) VALUES(?,?,?,?,?,0,?,?)',
      )
      .run(
        id,
        ago(days + 1),
        ago(days),
        summary,
        exchanges,
        ago(days),
        exchanges ? JSON.stringify([`of ${id}`]) : null,
      );
    f.db.prepare('INSERT INTO episodes_fts(summary,episode_id) VALUES(?,?)').run(summary, id);
  };
  add('ancient', 500);
  add('old', 400);
  add('empty', 390, '', 0);
  add('fresh', 10);
  // Forgetting and restoring a summary writes its words into the history as well.
  f.store.memory.forgetEpisode('old', 'owner');
  f.store.memory.restoreEpisode('old', 'owner');
  f.store.memory.forgetEpisode('fresh', 'owner');
  f.store.memory.restoreEpisode('fresh', 'owner');
  assert.equal(pruneDue(f.db, NOW).episodes, 3);
  assert.equal((await f.prune()).episodes, 3);
  assert.deepEqual(
    f.db
      .prepare('SELECT id,summary,requests FROM episodes ORDER BY until')
      .all()
      .map((r) => [r.id, r.summary, r.requests]),
    [
      ['ancient', '…', '["of ancient"]'],
      ['old', '…', '["of old"]'],
      ['fresh', 'we talked', '["of fresh"]'],
    ],
    'a day without a conversation has no request to keep',
  );
  assert.deepEqual(
    f.store.memory.recallEpisodes('we talked', 5).map((e) => e.id),
    ['fresh'],
  );
  assert.equal(f.count('episodes_fts'), 1);
  assert.deepEqual([f.store.memory.historyOf('old').length, f.store.memory.historyOf('fresh').length], [0, 2]);
  assert.equal(pruneDue(f.db, NOW).episodes, 0);
  assert.equal((await f.prune()).episodes, undefined, 'nothing on a repeat run');
  const lone = fixture();
  lone.db
    .prepare("INSERT INTO episodes(id,since,until,summary,exchanges,proposed,created) VALUES('only',?,?,'x',1,0,?)")
    .run(ago(401), ago(400), ago(400));
  await lone.prune();
  assert.equal(lone.count("episodes WHERE summary='x'"), 1);
});

test('fact history: the history of a fact forgotten over 30 days ago goes; active facts keep theirs', async () => {
  const f = fixture();
  const fact = (id: string, status: string, updated: string) => {
    f.db
      .prepare("INSERT INTO facts(id,text,status,source,created,updated) VALUES(?,'likes tea',?,'owner',?,?)")
      .run(id, status, ago(300), updated);
    f.db
      .prepare("INSERT INTO fact_history(fact_id,kind,text,source,created) VALUES(?,'created','likes tea','owner',?)")
      .run(id, ago(300));
  };
  fact('gone-old', 'forgotten', ago(40));
  fact('gone-new', 'forgotten', ago(10));
  fact('live', 'active', ago(40));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT DISTINCT fact_id AS id FROM fact_history ORDER BY id')
      .all()
      .map((r) => r.id),
    ['gone-new', 'live'],
  );
  assert.equal(f.count('facts'), 3);
});

test('the diary: entries over a year old go', async () => {
  const f = fixture();
  for (const [day, at] of [
    ['2029-01-01', ago(500)],
    ['2031-06-01', ago(14)],
  ] as const)
    f.db.prepare("INSERT INTO chronicle_eva_entries VALUES(?,'en','A quiet day','m',1,0,?)").run(day, at);
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT day FROM chronicle_eva_entries')
      .all()
      .map((r) => r.day),
    ['2031-06-01'],
  );
});

test('reminders: done or cancelled over 180 days ago go; one still waiting stays however old', async () => {
  const f = fixture();
  const add = (id: string, delivered: string | null, cancelled: string | null) =>
    f.db
      .prepare("INSERT INTO reminders(id,title,due,created,delivered,cancelled) VALUES(?,'Call mum',?,?,?,?)")
      .run(id, ago(300), ago(400), delivered, cancelled);
  add('done-old', ago(200), null);
  add('cancelled-old', null, ago(200));
  add('done-new', ago(100), null);
  add('waiting', null, null);
  f.db.prepare("INSERT INTO reminder_done(reminder_id,at) VALUES('done-old',?)").run(ago(200));
  f.db
    .prepare("INSERT INTO deliveries(id,reminder_id,message,created,read_at) VALUES('d1','done-old','Call mum',?,NULL)")
    .run(ago(200));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM reminders ORDER BY id')
      .all()
      .map((r) => r.id),
    ['done-new', 'waiting'],
  );
  assert.equal(f.count('reminder_done'), 0);
});

test('the inbox: messages read over 90 days ago go with their channel rows; unread ones stay', async () => {
  const f = fixture();
  const add = (id: string, readAt: string | null) => {
    f.db.prepare("INSERT INTO deliveries(id,message,created,read_at) VALUES(?,'Hello',?,?)").run(id, ago(200), readAt);
    f.db.prepare("INSERT INTO delivery_channels(delivery_id,channel,created) VALUES(?,'push',?)").run(id, ago(200));
  };
  add('read-old', ago(100));
  add('read-new', ago(10));
  add('unread-old', null);
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM deliveries ORDER BY id')
      .all()
      .map((r) => r.id),
    ['read-new', 'unread-old'],
  );
  assert.equal(f.count('delivery_channels'), 2);
});

test('watches: a run finished over 90 days ago goes with its notices; an unfinished one stays', async () => {
  const f = fixture();
  const add = (trigger: string, finished: string | null) => {
    f.sortie('s-' + trigger, finished);
    f.db
      .prepare("INSERT INTO watch_runs VALUES(?,'slot',?,'Watch the mail',3,'{}','done',?,?,?)")
      .run(trigger, 's-' + trigger, ago(200), ago(200), finished);
    f.db
      .prepare("INSERT INTO watch_notices(id,sortie_id,message) VALUES(?,?,'Mail arrived')")
      .run('n-' + trigger, 's-' + trigger);
  };
  add('old', ago(100));
  add('running', null);
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT trigger_id AS t FROM watch_runs')
      .all()
      .map((r) => r.t),
    ['running'],
  );
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM watch_notices')
      .all()
      .map((r) => r.id),
    ['n-running'],
  );
});

test('work sent to another base: done over 30 days ago goes; unfinished stays', async () => {
  const f = fixture();
  const add = (id: string, done: string | null) => {
    f.db
      .prepare(
        "INSERT INTO kaji_outbox(id,sortie_id,base,tool,args,request,created,done,result) VALUES(?,'s','b','t','{}','req',?,?,'res')",
      )
      .run(id, ago(200), done);
    f.db.prepare('INSERT INTO kaji_outbox_pilots VALUES(?,?)').run(id, 'p');
  };
  add('done-old', ago(40));
  add('done-new', ago(5));
  add('pending', null);
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM kaji_outbox ORDER BY id')
      .all()
      .map((r) => r.id),
    ['done-new', 'pending'],
  );
  assert.equal(f.count('kaji_outbox_pilots'), 2);
});

test('orchestration: a run that ended over 30 days ago goes with its pieces; a running one stays', async () => {
  const f = fixture();
  const add = (id: string, status: string, updated: string) => {
    f.db
      .prepare("INSERT INTO orchestration_runs VALUES(?,?,?, '{}','{}',?,?)")
      .run(id, 's-' + id, status, ago(200), updated);
    f.db
      .prepare(
        "INSERT INTO orchestration_chunks(run_id,chunk_id,status,depends_on_json,item_keys_json,updated_at) VALUES(?,'c','pending','[]','[]',?)",
      )
      .run(id, updated);
    f.db
      .prepare("INSERT INTO orchestration_handoffs VALUES(?,'c',1,'coder','reviewer',NULL,'summary','[]',?)")
      .run(id, updated);
    f.db.prepare("INSERT INTO orchestration_piece_sorties VALUES(?,'c',?)").run(id, 'p-' + id);
    f.db.prepare("INSERT INTO orchestration_owner_cards VALUES(?,'c',1,?,NULL)").run(id, 'd-' + id);
    f.db.prepare("INSERT INTO orchestration_plan_calls VALUES(?,'h',2)").run('s-' + id);
  };
  add('ended-old', 'completed', ago(40));
  add('ended-new', 'failed', ago(5));
  add('running-old', 'running', ago(40));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM orchestration_runs ORDER BY id')
      .all()
      .map((r) => r.id),
    ['ended-new', 'running-old'],
  );
  for (const t of [
    'orchestration_chunks',
    'orchestration_handoffs',
    'orchestration_owner_cards',
    'orchestration_piece_sorties',
    'orchestration_plan_calls',
  ])
    assert.equal(f.count(t), 2, t);
});

test('coding job detail: a job that ended over 30 days ago goes; a running one stays', async () => {
  const f = fixture();
  const add = (id: string, ended: string | null) =>
    f.db
      .prepare(
        "INSERT INTO eva_jobs(id,sortie_id,lock_key,hash,state,started,ended,detail) VALUES(?,'s','k','h','x',?,?,'detail')",
      )
      .run(id, ago(200), ended);
  add('old', ago(40));
  add('new', ago(5));
  add('running', null);
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM eva_jobs ORDER BY id')
      .all()
      .map((r) => r.id),
    ['new', 'running'],
  );
});

test('lists: ticked items over 30 days old go; unticked ones stay', async () => {
  const f = fixture();
  f.db.prepare("INSERT INTO lists VALUES('l','Shopping','shopping',?,?)").run(ago(300), ago(300));
  const item = (id: string, done: number, updated: string) =>
    f.db.prepare("INSERT INTO list_items VALUES(?,'l',?,?,?,1,?,?)").run(id, id, id, done, ago(300), updated);
  item('ticked-old', 1, ago(40));
  item('ticked-new', 1, ago(5));
  item('open-old', 0, ago(40));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM list_items ORDER BY id')
      .all()
      .map((r) => r.id),
    ['open-old', 'ticked-new'],
  );
});

test('saved documents: the history of a document removed over 30 days ago goes; the document itself and live ones keep theirs', async () => {
  const f = fixture();
  const add = (id: string, status: string, updated: string) => {
    f.db
      .prepare(
        "INSERT INTO saved_documents(id,title,category,body,status,source,created,updated) VALUES(?,'Soup','recipe','Boil',?, 'owner',?,?)",
      )
      .run(id, status, ago(300), updated);
    f.db
      .prepare(
        "INSERT INTO saved_document_history(document_id,kind,title,category,body,source,created) VALUES(?,'created','Soup','recipe','Boil','owner',?)",
      )
      .run(id, ago(300));
  };
  add('gone-old', 'removed', ago(40));
  add('gone-new', 'removed', ago(10));
  add('live', 'active', ago(40));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT DISTINCT document_id AS id FROM saved_document_history ORDER BY id')
      .all()
      .map((r) => r.id),
    ['gone-new', 'live'],
  );
});

test('pantry purchases over a year old go', async () => {
  const f = fixture();
  f.db.prepare("INSERT INTO pantry_items VALUES('i','Rice','rice',NULL,0,?)").run(ago(500));
  for (const [id, days] of [
    ['old', 400],
    ['new', 30],
  ] as const)
    f.db.prepare("INSERT INTO pantry_purchases VALUES(?,'i',?,'owner',?)").run(id, ago(days), ago(days));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM pantry_purchases')
      .all()
      .map((r) => r.id),
    ['new'],
  );
});

test('milestones over a year old go', async () => {
  const f = fixture();
  for (const days of [400, 30])
    f.db.prepare("INSERT INTO milestones(at,kind,subject) VALUES(?,'k','s')").run(ago(days));
  await f.prune();
  assert.equal(f.count('milestones'), 1);
});

test('drone crashes over two years old go', async () => {
  const f = fixture();
  f.db.prepare("INSERT INTO drones VALUES('d','Quad',NULL,NULL,?)").run(ago(900));
  for (const [id, days] of [
    ['old', 800],
    ['new', 100],
  ] as const)
    f.db
      .prepare(
        "INSERT INTO drone_crashes(id,drone_id,category,position,damage,crashed_at) VALUES(?,'d','frame','front','bent',?)",
      )
      .run(id, ago(days));
  await f.prune();
  assert.deepEqual(
    f.db
      .prepare('SELECT id FROM drone_crashes')
      .all()
      .map((r) => r.id),
    ['new'],
  );
});

test('battery records of a pack retired over a year ago go; the pack and a live pack’s records stay', async () => {
  const f = fixture();
  let pack = 0;
  const add = (id: string, retired: string | null) => {
    f.db
      .prepare(
        "INSERT INTO batteries(id,pack_number,label,brand,battery_type,cell_count,capacity_mah,purchase_date,retired_at,created_at) VALUES(?,?,?,'b','lipo',4,1300,'2029-01-01',?,?)",
      )
      .run(id, ++pack, id, retired, ago(900));
    f.db.prepare("INSERT INTO battery_usage_records VALUES(?,?,'stored',?)").run('u-' + id, id, ago(800));
    f.db.prepare("INSERT INTO battery_resistance_records VALUES(?,?,'[]',0,?)").run('r-' + id, id, ago(800));
  };
  add('retired-old', ago(400));
  add('retired-new', ago(30));
  add('live', null);
  await f.prune();
  assert.equal(f.count('batteries'), 3);
  assert.deepEqual(
    f.db
      .prepare('SELECT battery_id AS id FROM battery_usage_records ORDER BY id')
      .all()
      .map((r) => r.id),
    ['live', 'retired-new'],
  );
  assert.equal(f.count('battery_resistance_records'), 2);
});

test('a second prune the same day changes nothing', async () => {
  const f = fixture();
  f.sortie('old', ago(100));
  f.db.prepare("INSERT INTO milestones(at,kind,subject) VALUES(?,'k','s')").run(ago(400));
  assert.ok(Object.values(await f.prune()).some((n) => n > 0));
  assert.ok(Object.values(await f.prune()).every((n) => n === 0));
});
