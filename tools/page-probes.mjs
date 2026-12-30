// F-173-T48: what tools/page-check.mjs asks inside the page. Copied from the project harness `angular/tools/`. The whole
// function goes to the browser as text, so it uses nothing from outside itself. Each answer is a list of
// { fault, text }, or { except } with the number of the exception that covers it.
/* global MutationObserver, document, getComputedStyle, location, matchMedia, window */
export function probes(settings) {
  const root = document.documentElement;
  const CONTROL =
    'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], [contenteditable=true], ' +
    [
      'button',
      'link',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'tab',
      'switch',
      'checkbox',
      'option',
      'radio',
    ]
      .map((r) => `[role=${r}]`)
      .join(', ');
  const PRESSED =
    'button, summary, a[href], input[type=button], input[type=submit], input[type=reset], [role=button], [role=link], [role=menuitem], [role=tab], [role=switch]';
  // one stop for Tab, the arrow keys inside
  const GROUP =
    '[role=tablist], [role=menu], [role=menubar], [role=listbox], [role=radiogroup], [role=tree], [role=toolbar], [role=grid]';
  const short = (s) =>
    s.trim().replace(/\s+/g, ' ').length > 40 ? `${s.trim().slice(0, 40)}…` : s.trim();
  const nameOf = (el) =>
    short(el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '');
  const called = (el) => {
    const mark = el.id ? `#${el.id}` : el.classList.length ? `.${el.classList[0]}` : '';
    return `${el.localName}${nameOf(el) ? ` "${nameOf(el)}"` : mark}`;
  };
  const told = new Map(); // fault -> the elements it already named, so a second look names only what is new
  const finding = (fault, el, text) => {
    if (!told.has(fault)) told.set(fault, new Set());
    const key = fault === 'colours' || fault === 'words' ? `${called(el)} ${text}` : el;
    if (told.get(fault).has(key)) return [];
    told.get(fault).add(key);
    const except = settings.except.findIndex(
      (e) => e.fault === fault && e.selector && el.closest(e.selector),
    );
    return [except < 0 ? { fault, text } : { except }];
  };

  const seen = (el) =>
    el.checkVisibility
      ? el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length > 0
      : el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const isModal = (el) => {
    if (el.getAttribute('aria-modal') === 'true') return true;
    try {
      return el.matches('dialog:modal');
    } catch {
      return false; // a browser without :modal
    }
  };
  const modal = () =>
    [...document.querySelectorAll('dialog, [aria-modal=true]')]
      .filter((e) => isModal(e) && seen(e))
      .at(-1);
  const inUse = (el) => seen(el) && !el.closest('[inert]') && (modal()?.contains(el) ?? true);
  const controls = () =>
    [...document.querySelectorAll(CONTROL)].filter((e) => inUse(e) && !e.matches(':disabled'));
  const isIcon = (el) => /icon|symbol/i.test(getComputedStyle(el).fontFamily);
  const texts = () => {
    const walk = document.createTreeWalker(document.body, 4); // 4: text nodes
    const out = [];
    while (walk.nextNode()) {
      const el = walk.currentNode.parentElement;
      if (
        !walk.currentNode.data.trim() ||
        el.closest('script, style, noscript, template, option, textarea')
      )
        continue;
      if (inUse(el) && !isIcon(el)) out.push({ node: walk.currentNode, el });
    }
    return out;
  };
  const rects = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
  };

  // ------------------------------------------------------------------------------------------------ wider, cut, covered
  /** Goes up from `el` through what can hide a part of it: 'hidden', 'cut', 'scrolls' (a person can reach it) or ''. */
  function edge(el, rect) {
    let across = true,
      down = true,
      place = getComputedStyle(el).position;
    const slack = 1 + rect.height / 4; // the box of a letter is higher than what is drawn
    for (let a = el; a && a !== document.body && a !== root; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (a !== el) {
        if (place === 'fixed' || (place === 'absolute' && s.position === 'static')) continue;
        place = s.position;
      }
      const b = a.getBoundingClientRect();
      const [x, y] = [s.overflowX || s.overflow, s.overflowY || s.overflow];
      const clips = (o) => /hidden|clip/.test(o);
      if ((clips(x) && b.width <= 1) || (clips(y) && b.height <= 1)) return 'hidden'; // folded, or for a screen reader
      if (across && clips(x) && (rect.left < b.left - 1 || rect.right > b.right + 1)) return 'cut';
      if (down && clips(y) && (rect.top < b.top - slack || rect.bottom > b.bottom + slack))
        return 'cut';
      if (/auto|scroll/.test(x)) across = false;
      if (/auto|scroll/.test(y)) down = false;
    }
    return across ? '' : 'scrolls';
  }
  /** Whether `hit` or what holds it, up to what it shares with `el`, paints something at this point. */
  function paints(hit, el, x, y) {
    if (hit.matches('img, svg, svg *, canvas, video, iframe')) return true;
    for (const node of hit.childNodes)
      if (node.nodeType === 3 && node.data.trim())
        if (rects(node).some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom))
          return true;
    for (let a = hit; a && !a.contains(el); a = a.parentElement) {
      const s = getComputedStyle(a);
      if (Number(s.opacity || 1) === 0) return false;
      if (s.backgroundImage && s.backgroundImage !== 'none') return true;
      if (s.backgroundColor && !/transparent|^rgba\(.*, 0\)$/.test(s.backgroundColor)) return true;
    }
    return false;
  }
  function under(el, rect, control) {
    if (getComputedStyle(el).pointerEvents === 'none') return null;
    const y = rect.top + rect.height / 2;
    for (const x of [rect.left + rect.width / 2, rect.left + 2, rect.right - 2]) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || el.contains(hit) || hit.contains(el)) continue;
      const label = hit.closest('label');
      if (label && (label.contains(el) || label.control === el)) continue;
      if (control || paints(hit, el, x, y)) return hit;
    }
    return null;
  }
  function layout(note = '') {
    const out = [];
    const wide = root.clientWidth;
    const scroll = window.scrollX || 0;
    const shown = texts();
    const cut = new Set();
    const wider = (el) =>
      out.push(...finding('wider', el, `${called(el)} runs out of the page${note}`));
    const over = [...document.body.querySelectorAll('*')].filter(
      (e) =>
        e.getBoundingClientRect().right + scroll > wide + 1 &&
        inUse(e) &&
        !edge(e, e.getBoundingClientRect()),
    );
    // the innermost ones: what holds them is only as wide as they are
    for (const el of over.filter((e) => !over.some((o) => o !== e && e.contains(o)))) wider(el);
    for (const { node, el } of shown)
      for (const r of rects(node)) {
        const at = edge(el, r);
        if (at) cut.add(el);
        if (at === 'cut') out.push(...finding('cut', el, `${called(el)} is cut${note}`));
        else if (
          !at &&
          (r.right + scroll > wide + 1 || (r.left + scroll < -1 && r.right + scroll > 0))
        )
          wider(el);
      }
    if (root.scrollWidth > wide + 1 && !told.get('wider')?.size)
      out.push(
        ...finding(
          'wider',
          document.body,
          `the page is ${root.scrollWidth - wide} px too wide${note}`,
        ),
      );
    const look = [
      ...controls().map((el) => [el, () => el.getBoundingClientRect(), true]),
      ...shown
        .filter(({ el }) => !cut.has(el))
        .map(({ node, el }) => [el, () => rects(node)[0], false]),
    ];
    for (const [el, where, control] of look) {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const r = where();
      if (!r || r.width <= 1 || r.height <= 1) continue;
      const hit = under(el, r, control);
      if (hit) out.push(...finding('covered', el, `${called(el)} is under ${called(hit)}${note}`));
    }
    window.scrollTo(0, 0);
    return out;
  }
  /** Doubles the longest word of each text: what another language, or a name somebody gives, does to a page. */
  function lengthen() {
    for (const { node } of texts()) {
      const long = (node.data.match(/\p{L}{4,}/gu) ?? []).sort((a, b) => b.length - a.length)[0];
      if (long) node.data = node.data.replace(long, () => long + long.toLowerCase());
    }
  }

  // ---------------------------------------------------------------------------------------------------- words, colours
  const NOT_FOR_PEOPLE = [
    ['the number of a record', /\b[A-Z]-\d{2,4}(?:-T\d{2,3})?\b/],
    [
      'a name of the code',
      /\b[a-z]{2,}(?:[A-Z][a-z0-9]+)+\b|\b\w*[A-Za-z0-9]_[A-Za-z0-9]\w*\b|\b\w+\(\)|--[a-z][\w-]+/,
    ],
    ['a file of the code', /\b[\w-]+\.(?:[cm]?[jt]s|scss)\b/],
    ['a value that is none', /\[object \w+\]|\{\{|^\s*(?:undefined|null|NaN)\s*$/],
  ];
  function words() {
    const said = texts().map(({ node, el }) => [el, node.data]);
    for (const el of document.querySelectorAll(
      '[aria-label], [title], [placeholder], [alt], option',
    ))
      if (inUse(el) || el.localName === 'option')
        for (const s of [
          ...['aria-label', 'title', 'placeholder', 'alt'].map((a) => el.getAttribute(a)),
          el.localName === 'option' && el.textContent,
        ])
          if (s) said.push([el, s]);
    said.push([root, document.title]);
    return said.flatMap(([el, s]) => {
      const plain = s.replace(/https?:\/\/\S+|\S+@\S+/g, ' ');
      return NOT_FOR_PEOPLE.flatMap(([what, pattern]) => {
        const found = pattern.exec(plain)?.[0];
        const where = el === root ? 'the title of the page' : called(el);
        return found ? finding('words', el, `${where} shows ${what}: ${found.trim()}`) : [];
      });
    });
  }
  function rules(list) {
    return [...list].flatMap((rule) => {
      if (rule.media && !matchMedia(rule.media.mediaText).matches) return [];
      return [...(rule.selectorText ? [rule] : []), ...(rule.cssRules ? rules(rule.cssRules) : [])];
    });
  }
  const valueOf = (el, token) => getComputedStyle(el).getPropertyValue(token).trim();
  function undeclared() {
    const used = [...document.querySelectorAll('[style*="var("]')].map((el) => [
      [el],
      el.style.cssText,
    ]);
    for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets ?? [])]) {
      let list;
      try {
        list = rules(sheet.cssRules);
      } catch {
        continue; // a sheet of another site cannot be read
      }
      for (const rule of list) {
        if (!rule.style.cssText.includes('var(')) continue;
        const plain = rule.selectorText.replace(
          /::[\w-]+(?:\([^)]*\))?|:(?:hover|focus(?:-visible|-within)?|active)\b/g,
          '',
        );
        let on;
        try {
          on = document.querySelectorAll(plain);
        } catch {
          on = document.querySelectorAll(rule.selectorText);
        }
        used.push([[...on].slice(0, 50), rule.style.cssText]);
      }
    }
    return used.flatMap(([on, css]) =>
      [...css.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)]
        .filter(([, property]) =>
          /colou?r$|^background|^border|^outline|^fill$|^stroke$|shadow$/.test(property),
        )
        // a token with a fallback may be missing: that is what the fallback is for
        .flatMap(([, , value]) => [...value.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]))
        .flatMap((token) => {
          const el = on.find((e) => !valueOf(e, token));
          return el
            ? finding('colours', el, `${token} is used by ${called(el)} and not declared`)
            : [];
        }),
    );
  }
  /** What a token paints, as [red, green, blue, alpha], or null when the browser cannot say. */
  function painted(token) {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.color = `var(${token})`;
    let colour = getComputedStyle(probe).color;
    probe.remove();
    if (/^var\(/.test(colour)) colour = valueOf(document.body, token);
    const plain = /^rgba?\(([^)]+)\)$/
      .exec(colour)?.[1]
      .split(/[\s,/]+/)
      .map(Number);
    if (plain) return [...plain.slice(0, 3), plain[3] ?? 1];
    const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext(
      '2d',
    );
    if (!pen) return null;
    pen.fillStyle = colour;
    pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  }
  const light = (rgb) => {
    const [r, g, b] = rgb.map((v) =>
      v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  function pair({ text, on, least = 4.5 }) {
    const gone = [text, on].filter((token) => !valueOf(document.body, token));
    if (gone.length) return `${gone.join(' and ')} is in pageCheck.pairs and not declared`;
    const [ink, paper] = [painted(text), painted(on)];
    if (!ink || !paper) return `${text} on ${on}: the browser cannot say what they paint`;
    if (paper[3] < 1)
      return `${text} on ${on}: ${on} lets through what is under it: name the colour under it`;
    const mixed = [0, 1, 2].map((i) => ink[i] * ink[3] + paper[i] * (1 - ink[3]));
    const [high, low] = [light(mixed), light(paper.slice(0, 3))].sort((a, b) => b - a);
    const contrast = Math.floor(((high + 0.05) / (low + 0.05)) * 100) / 100;
    return contrast < least ? `${text} on ${on}: contrast ${contrast}, needs ${least}` : '';
  }
  const colours = () => [
    ...undeclared(),
    ...settings.pairs.flatMap((p) => (pair(p) ? finding('colours', document.body, pair(p)) : [])),
  ];
  /** What the view gave: its width, its language, and the colours of the page for a comparison of light and dark. */
  function view() {
    const paint = [root, document.body].map((e) => [
      getComputedStyle(e).backgroundColor,
      getComputedStyle(e).color,
    ]);
    const tokens = settings.pairs.flatMap((p) => [
      valueOf(document.body, p.text),
      valueOf(document.body, p.on),
    ]);
    return {
      width: window.innerWidth,
      language: root.lang,
      paint: JSON.stringify([paint, tokens]),
    };
  }

  // --------------------------------------------------------------------------------------------------------- keyboard
  const active = () => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };
  let left; // what Tab has not reached yet
  function mouseOnly() {
    left = new Set(controls());
    const pointer = (e) => e && getComputedStyle(e).cursor === 'pointer';
    return {
      stops: left.size,
      found: [...document.body.querySelectorAll('*')]
        .filter((e) => pointer(e) && !pointer(e.parentElement) && inUse(e))
        .filter((e) => !e.closest(`${CONTROL}, label`) && !e.querySelector(CONTROL))
        .flatMap((e) => finding('keyboard', e, `${called(e)} works only with the mouse`)),
    };
  }
  /** After a Tab: how many controls are still to be reached. */
  function tabbed() {
    const el = active();
    if (el) left.delete(el);
    return left.size;
  }
  function unreached() {
    const reached = (el) =>
      el && [...el.querySelectorAll(CONTROL)].some((e) => !left.has(e) && inUse(e));
    return (
      [...left]
        .filter((e) => e.isConnected && inUse(e) && !reached(e.closest(GROUP)))
        .filter(
          (e) =>
            !(
              e.type === 'radio' &&
              [...document.getElementsByName(e.name)].some((r) => !left.has(r))
            ),
        )
        // a stop for scripts only (a heading that takes the focus) is no control
        .filter(
          (e) => !(e.matches('[tabindex="-1"]') && !e.matches(CONTROL.replace(' [tabindex],', ''))),
        )
        .flatMap((e) => finding('keyboard', e, `${called(e)} is not reached with Tab`))
    );
  }
  const keyOf = (el) => {
    if (el.localName !== 'a') return `${el.getAttribute('role') ?? el.localName} ${nameOf(el)}`;
    const to = new URL(el.href, location.href);
    return `link ${(to.pathname + to.hash).replace(/\d+/g, '0')}`;
  };
  const pressable = () => controls().filter((e) => e.matches(PRESSED));
  /** The key of each thing to press, once each; a link that leaves the app is the browser's. */
  function targets() {
    const out = { keys: new Set(), excepted: [] };
    for (const el of pressable()) {
      if (el.localName === 'a')
        if (
          el.target === '_blank' ||
          el.hasAttribute('download') ||
          new URL(el.href, location.href).origin !== location.origin
        )
          continue;
      const except = settings.except.findIndex(
        (e) => e.fault === 'keyboard' && el.closest(e.selector),
      );
      if (except < 0) out.keys.add(keyOf(el));
      else out.excepted.push({ except });
    }
    return { ...out, keys: [...out.keys] };
  }
  let pressed;
  function focusOn(key) {
    const el = pressable().find((e) => keyOf(e) === key);
    if (!el) return `${key}: it is not there any more when the page opens again`;
    el.focus();
    if (active() !== el) return `${called(el)} cannot take the focus`;
    pressed = { el, name: called(el), heard: false, changed: false, modal: modal() };
    window.addEventListener('click', () => (pressed.heard = true), { capture: true, once: true });
    window.addEventListener('keydown', (e) => (pressed.heard ||= e.defaultPrevented), {
      once: true,
    });
    new MutationObserver(() => (pressed.changed = true)).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    return '';
  }
  /** Resolves when nothing has changed for a tenth of a second, or after two seconds. */
  const quiet = () =>
    new Promise((done) => {
      const end = () => {
        watch.disconnect();
        clearTimeout(last);
        clearTimeout(soon);
        done(true);
      };
      const last = setTimeout(end, 2000);
      let soon = setTimeout(end, 100);
      const watch = new MutationObserver(() => {
        clearTimeout(soon);
        soon = setTimeout(end, 100);
      });
      watch.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    });
  const focusFault = () => {
    const el = active();
    if (!el || el === document.body || el === root) return 'the focus is lost';
    if (modal() && !modal().contains(el)) return 'the focus is behind the dialog';
    return seen(el) ? '' : 'the focus is on something that is not shown';
  };
  /** After Enter: what is wrong, whether the page changed, and whether something opened that Escape closes. */
  async function entered() {
    await quiet();
    const { el, name, heard, changed } = pressed;
    const wrong = heard || changed ? focusFault() : 'Enter does nothing';
    const dialog = modal() && modal() !== pressed.modal;
    const menu = el.isConnected && el.matches('[aria-haspopup][aria-expanded=true]');
    pressed.opened = dialog ? modal() : null;
    return { changed, wrong: wrong && `${name}: ${wrong}`, opened: Boolean(dialog || menu) };
  }
  async function escaped() {
    await quiet();
    const { el, name, opened } = pressed;
    if (opened ? opened.isConnected && seen(opened) : el.getAttribute('aria-expanded') === 'true')
      return `${name}: Escape does not close what it opened`;
    if (el.isConnected && active() !== el)
      return `${name}: after Escape the focus is not back on it`;
    return '';
  }
  window.pageProbes = {
    colours,
    entered,
    escaped,
    focusOn,
    layout,
    lengthen,
    mouseOnly,
    quiet,
    tabbed,
    targets,
    unreached,
    view,
    words,
  };
}
