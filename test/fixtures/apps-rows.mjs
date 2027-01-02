// @ts-check
// F-265-T05: one registered app per kind of card, as in the approved drawing (docs/design/F-265), with invented names.
const mac = (id, icon, name, en, it, rest) => ({
  id,
  kind: 'mac',
  icon,
  name,
  what: { en, it },
  address: `http://127.0.0.1:${rest.port ?? 4391}`,
  runs: rest.runs ?? 'on-demand',
  idleMinutes: rest.runs === 'always' ? null : 30,
  state: rest.state,
  buttons: rest.buttons ?? [],
  ...rest.more,
});
/** @returns {import('../../src/app-row.ts').AppRow[]} */
export const drawnApps = () => [
  mac('atlas', '🗺️', 'Atlas', 'Trips and places', 'Viaggi e luoghi', {
    state: 'running',
    buttons: ['open', 'stop'],
    runs: 'always',
    more: { busy: false },
  }),
  mac('chalk', '🗿', 'Chalk', 'Drawings and boards', 'Disegni e lavagne', { state: 'off', buttons: ['open'] }),
  mac('plans', '🏗️', 'Plans', 'Parts lists and build notes', 'Liste dei pezzi e note di montaggio', {
    state: 'starting',
    buttons: ['stop'],
  }),
  mac('hangar', '🚁', 'Hangar', 'Batteries, drones and spares', 'Batterie, droni e ricambi', {
    state: 'off',
    buttons: ['open', 'update'],
    more: { update: { installed: '0123456'.repeat(6).slice(0, 40), newest: '89abcde'.repeat(6).slice(0, 40) } },
  }),
  {
    id: 'spots',
    kind: 'site',
    icon: '🏚️',
    name: 'Spots',
    what: { en: 'Flying spots', it: 'Posti dove volare' },
    address: 'https://spots.example.org/',
    state: 'online',
    buttons: ['open'],
  },
  mac('parts', '🧱', 'Parts', 'Catalogue of the screen parts', 'Catalogo dei pezzi delle schermate', {
    state: 'off',
    buttons: ['open'],
  }),
  mac('tent', '🪴', 'Tent', 'Grow tent', 'Tenda di coltivazione', { state: 'not-installed' }),
];
/** The states the drawing does not show. @returns {import('../../src/app-row.ts').AppRow[]} */
export const troubledApps = () => [
  mac('taken', '🧪', 'Taken', 'An invented app', 'Un’app inventata', {
    state: 'port-used',
    port: 4392,
    more: { usedBy: 'python' },
  }),
  mac('swapped', '🧪', 'Swapped', 'An invented app', 'Un’app inventata', {
    state: 'changed',
    buttons: ['register', 'stop'],
  }),
  mac('silent', '🧪', 'Silent', 'An invented app', 'Un’app inventata', {
    state: 'not-answering',
    buttons: ['stop'],
    more: { busy: null, log: '/Users/someone/.silent/logs/elettroencefalograficamente-incontrovertibilmente.log' },
  }),
  mac('halfway', '🧪', 'Halfway', 'An invented app', 'Un’app inventata', {
    state: 'unfinished',
    buttons: ['back'],
    more: { back: { version: '1.2.0', since: '2026-12-22T13:05:00.000Z', folder: '/Users/someone/.halfway/data-set-aside-x' } },
  }),
];
