// F-130-T59: `nerv open [full | dashboard] [chrome | firefox | safari | edge]`: which page, and which browser. Without a
// name the default browser of this computer opens it. Starting a program is the caller's, so that no test opens one.
export type OpenPage = '/' | '/full' | '/dashboard/';

/** The browsers by the name one types, as macOS calls them. */
const BROWSERS: Record<string, string> = {
  chrome: 'Google Chrome',
  firefox: 'Firefox',
  safari: 'Safari',
  edge: 'Microsoft Edge',
};
const PAGES: Record<string, OpenPage> = { full: '/full', dashboard: '/dashboard/' };

export function openTarget(args: readonly string[]): { page: OpenPage; browser: string | undefined; print: boolean } {
  const words = args.filter((a) => a !== '--print').map((a) => a.toLowerCase());
  const pages = words.filter((w) => Object.hasOwn(PAGES, w));
  const browsers = words.filter((w) => Object.hasOwn(BROWSERS, w));
  if (pages.length + browsers.length !== words.length || pages.length > 1 || browsers.length > 1)
    throw new Error(`Usage: open [full | dashboard] [${Object.keys(BROWSERS).join(' | ')}] [--print]`);
  return { page: PAGES[pages[0] ?? ''] ?? '/', browser: browsers[0], print: args.includes('--print') };
}

type Run = (command: string, args: string[]) => { status: number | null; stderr: string };

/** Opens `url`; the address to print when nothing could. A browser asked for by name that cannot open is said. */
export function openUrl(url: string, browser: string | undefined, platform: string, run: Run): string | undefined {
  if (browser !== undefined) {
    if (platform !== 'darwin')
      throw new Error(
        'A browser by its name opens on a Mac only. Here: nerv open, or nerv open --print and its address.',
      );
    const app = BROWSERS[browser]!;
    const { status, stderr } = run('open', ['-a', app, url]);
    if (status === 0) return undefined;
    // What `open` says holds the address with its login code: it is not repeated.
    throw new Error(
      /unable to find application/i.test(stderr) ? `${app} is not installed on this Mac.` : `${app} did not open.`,
    );
  }
  // Windows: `start` is a cmd built-in; its first quoted argument is a window title, hence the empty string.
  const opener: Record<string, [string, string[]]> = {
    darwin: ['open', [url]],
    linux: ['xdg-open', [url]],
    win32: ['cmd', ['/c', 'start', '', url]],
  };
  const with_ = opener[platform];
  return with_ && run(...with_).status === 0 ? undefined : url;
}
