// F-142-T06: the invented pictures of the pack nerv-picture, as pages a browser draws. `v` holds the words of a case.
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const styled = (css, body) =>
  `<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font:14px/1.4 sans-serif;color:black;background:white}${css}</style>${body}`;

const desktop = 'body{background:lightsteelblue}.w{position:absolute;background:white;border:1px solid gray;border-radius:10px}';

/** Rows of made-up codes and prices, the same at every drawing; the asked row stands low on the right. */
function table(v) {
  const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const cell = (r, c) => {
    const n = r * 7 + c * 13;
    const code = `${letters[n % 23]}${letters[(n * 5 + 3) % 23]}-${1000 + ((n * 397) % 8999)}`;
    const price = `${100 + ((n * 61) % 899)},${String((n * 37) % 100).padStart(2, '0')}`;
    return r === 30 && c === 3 ? [v.ask, v.value] : [code, price];
  };
  const rows = Array.from({ length: 46 }, (_, r) => {
    const cells = Array.from({ length: 5 }, (_, c) => cell(r, c).map((x) => `<td>${escape(x)}</td>`).join(''));
    return `<tr>${cells.join('')}</tr>`;
  });
  return styled(
    'body{padding:20px;font-size:11px}h1{font-size:16px;margin:0 0 8px;height:24px}table{border-collapse:collapse;width:1680px}td{border:1px solid lightgray;height:22px;padding:0 8px}',
    `<h1>${escape(v.title)}</h1><table>${rows.join('')}</table>`,
  );
}

const toggle = (on) =>
  `<svg width="44" height="24"><rect width="44" height="24" rx="12" fill="${on ? 'seagreen' : 'darkgray'}"/><circle cx="${on ? 32 : 12}" cy="12" r="10" fill="white"/></svg>`;

export const SCENES = {
  'error-window': (v) =>
    styled(
      desktop,
      `<div class="w" style="left:620px;top:420px;width:460px;padding:24px"><b>${escape(v.app)}</b><p>${escape(v.text)}</p><p>${escape(v.code)}</p><button>${escape(v.button)}</button></div>`,
    ),
  settings: (v) =>
    styled(
      desktop + '.r{display:flex;justify-content:space-between;padding:14px 0;border-top:1px solid lightgray}',
      `<div class="w" style="left:420px;top:160px;width:880px;height:700px;padding:28px"><h1>${escape(v.title)}</h1>` +
        [[v.on, true], [v.off, false], [v.other, true]]
          .map(([name, on]) => `<div class="r"><span>${escape(name)}</span>${toggle(on)}</div>`)
          .join('') +
        '</div>',
    ),
  'small-table': table,
  'web-page': (v) =>
    styled(
      'body{padding:60px 340px;font-size:18px}aside{margin-top:40px;padding:16px;border:1px solid gray}',
      `<h1>${escape(v.title)}</h1><p>${escape(v.text)}</p><aside>${escape(v.command)}</aside>`,
    ),
  photo: (v) =>
    styled(
      '',
      `<svg width="1728" height="1117"><rect width="1728" height="1117" fill="${escape(v.wall)}"/><rect y="760" width="1728" height="357" fill="peru"/><path d="M1010 480h90a90 90 0 0 1 0 210h-90" fill="none" stroke="${escape(v.mug)}" stroke-width="36"/><path d="M640 400h380v360a70 70 0 0 1-70 70H710a70 70 0 0 1-70-70z" fill="${escape(v.mug)}"/><ellipse cx="830" cy="400" rx="190" ry="36" fill="saddlebrown"/></svg>`,
    ),
  label: (v) =>
    styled(
      'body{background:tan}div{position:absolute;left:564px;top:300px;width:600px;padding:50px;background:ivory;border:6px double black;text-align:center;font:34px/1.6 serif}',
      `<div><b>${escape(v.name)}</b><br>${escape(v.weight)}<br>${escape(v.until)}</div>`,
    ),
  empty: () => styled('', ''),
};
