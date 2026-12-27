// B-588: runs before the first paint (web/src/index.html): the background of the theme chosen last on this device, kept by
// web/src/theme.ts, so the page does not start in another colour. Without one, styles.css has the default theme's.
try {
  const kept = JSON.parse(localStorage.getItem('nerv.workspace.start'));
  const device = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const mode = kept?.mode === 'auto' ? device : kept?.mode;
  const bg = mode === 'dark' || mode === 'light' ? kept[mode] : '';
  if (/^#[0-9a-f]{6}$/.test(bg)) {
    document.documentElement.style.setProperty('--bg', bg);
    document.documentElement.style.colorScheme = mode;
    document.querySelector('meta[name="theme-color"]').content = bg;
  }
} catch {
  /* nothing kept or storage blocked */
}
