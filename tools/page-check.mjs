// F-173-T48: one check of every page of an app: each route in each language at 390, 768 and 1440 px, light and dark, also
// with long words; then the keyboard. Copied from the project harness `angular/tools/`; what differs per project is
// `pageCheck` in .harness.json (docs/agents/angular-checks.md). The project passes its own browser driver. Playwright:
//
//   const report = await checkPages(JSON.parse(readFileSync('.harness.json', 'utf8')).pageCheck, {
//     open: async (route, { width, height, theme, language }) => {
//       await page.setViewportSize({ width, height });
//       await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
//       await page.goto(`${base}${route}?lang=${language}`); // however the app is told its language
//     },
//     evaluate: (expression) => page.evaluate(expression),
//     press: (key) => page.keyboard.press(key),
//     picture: (path) => page.screenshot({ path, fullPage: true }),
//   });
//   expect(report.text).toBe('');
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { probes } from './page-probes.mjs';
import { settingsProblems } from './page-settings.mjs';

const SIZES = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

/** Every fault of every page: { faults: [{ route, fault, text, views }], text } (one line each, '' when all is well). */
export async function checkPages(
  pages,
  { open, evaluate, press, picture, folder = 'page-pictures' },
) {
  const wrong = settingsProblems(pages ?? {});
  if (wrong.length) throw new Error(`.harness.json: ${wrong.join('; ')}`);
  const settings = { pairs: pages.pairs, except: pages.except ?? [] };
  const found = new Map();
  const used = new Set();
  const add = (route, view, list) => {
    for (const { fault, text, except } of list) {
      if (except !== undefined) {
        used.add(except);
        continue;
      }
      const key = `${route}: ${fault}: ${text}`;
      if (!found.has(key)) found.set(key, { route, fault, text, views: new Set() });
      found.get(key).views.add(view);
    }
  };
  const ask = (name, ...args) =>
    evaluate(`window.pageProbes.${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`);
  const start = async (route, view) => {
    await open(route, view);
    await evaluate(`(${probes})(${JSON.stringify(settings)})`);
    await ask('quiet');
  };

  /** What a person sees in one view; the picture is taken before the words grow. */
  async function look(route, view, pictures) {
    const name = `${view.language} ${view.width} ${view.theme}`;
    await start(route, view);
    const { width, language, paint } = await ask('view');
    const asked = [];
    if (width !== view.width) asked.push(`the page is ${width} px wide, asked ${view.width}`);
    if (language.split('-')[0] !== view.language.split('-')[0])
      asked.push(`the page says language "${language}", asked "${view.language}"`);
    add(
      route,
      name,
      asked.map((text) => ({ fault: 'view', text })),
    );
    const file = `${route.replace(/[^\w-]+/g, '_')}-${pictures.length + 1}-${name.replaceAll(' ', '-')}.png`;
    await picture(join(folder, file));
    pictures.push({ file, route, ...view });
    for (const probe of ['layout', 'words', 'colours']) add(route, name, await ask(probe));
    await ask('lengthen');
    await ask('quiet');
    add(route, name, await ask('layout', ' with long words'));
    return paint;
  }

  /** Enter on one button or link, then Escape when something opened. Returns whether the page must be opened again. */
  async function use(route, view, key) {
    const say = (text) =>
      text && add(route, `${view.language} ${view.width}`, [{ fault: 'keyboard', text }]);
    const gone = await ask('focusOn', key);
    if (gone) {
      say(gone);
      return true;
    }
    let after;
    try {
      await press('Enter');
      after = await evaluate('window.pageProbes ? window.pageProbes.entered() : null');
    } catch (err) {
      if (!/context was destroyed|navigat/i.test(err.message)) throw err;
    }
    if (!after) return true; // the browser loaded another page: the focus starts at its top
    say(after.wrong);
    if (after.opened) {
      await press('Escape');
      say(await ask('escaped'));
    }
    return after.changed;
  }
  const links = new Set(); // a link is followed once, not on every page that shows it
  async function keyboard(route, view, done) {
    const name = `${view.language} ${view.width}`;
    await start(route, view);
    const { stops, found: mouse } = await ask('mouseOnly');
    add(route, name, mouse);
    // a few more than there are: the browser's own stops, such as a list that scrolls
    for (let i = 0, still = stops; still && i < stops + 20; i++) {
      await press('Tab');
      still = await ask('tabbed');
    }
    add(route, name, await ask('unreached'));
    let again = true;
    const { keys, excepted } = await ask('targets');
    add(route, name, excepted);
    for (const key of keys) {
      const known = key.startsWith('link ') ? links : done;
      if (known.has(key)) continue;
      known.add(key);
      if (again) await start(route, view);
      again = await use(route, view, key);
    }
  }

  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const pictures = [];
  const paints = { light: [], dark: [] };
  for (const route of pages.routes) {
    for (const language of pages.languages)
      for (const size of SIZES)
        for (const theme of ['light', 'dark'])
          paints[theme].push(await look(route, { ...size, theme, language }, pictures));
    const done = new Set();
    for (const size of SIZES)
      await keyboard(route, { ...size, theme: 'light', language: pages.languages[0] }, done);
  }
  writeFileSync(join(folder, 'index.json'), `${JSON.stringify(pictures, null, 2)}\n`);
  if (paints.light.join() === paints.dark.join()) {
    const except = settings.except.findIndex((e) => e.fault === 'view');
    add(pages.routes[0], 'all', [
      except < 0 ? { fault: 'view', text: 'light and dark look the same' } : { except },
    ]);
  }
  settings.except.forEach((e, i) => {
    if (!used.has(i))
      add('pageCheck.except', 'all', [
        {
          fault: e.fault,
          text: `the exception for ${e.fault}${e.selector ? ` at ${e.selector}` : ''} is old: nothing needs it`,
        },
      ]);
  });
  const faults = [...found.values()].map((f) => ({ ...f, views: [...f.views] }));
  return {
    faults,
    text: faults.map((f) => `${f.route}: ${f.fault}: ${f.text} (${f.views.join(', ')})`).join('\n'),
  };
}
