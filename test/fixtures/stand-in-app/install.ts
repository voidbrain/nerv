// F-265-T03: puts the stand-in app in a home folder as an installed app would be: the built copy in ~/.standin/app and
// its launchd file. It writes files only and never talks to launchd.
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILES = ['app.json', 'server.mjs', 'build.mjs'];

interface StandIn {
  runs?: 'on-demand' | 'always';
  /** The version folder under ~/.standin. */
  folder?: string;
  app?: Record<string, unknown>;
  keys?: Record<string, string | null>;
}

/** A Node of the scratch home's own: the one that runs the tests can be writable by others, as on CI, which NERV refuses. */
export const standInNode = (home: string): string => join(home, 'bin/node');

/** The launchd file's text; `keys` replaces or adds raw XML values by key, null leaves a key out. */
export function standInAgent(home: string, { runs = 'on-demand', folder = 'app', keys = {} }: StandIn = {}): string {
  const base = join(home, '.standin');
  const text = (v: string) => `<string>${v.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</string>`;
  const all: Record<string, string | null> = {
    Label: text('com.voidbrain.standin'),
    ProgramArguments: `<array>${text(standInNode(home))}${text(join(base, folder, 'server.mjs'))}</array>`,
    WorkingDirectory: text(base),
    EnvironmentVariables: `<dict><key>STANDIN_PORT</key>${text('4390')}</dict>`,
    RunAtLoad: '<true/>',
    KeepAlive: runs === 'always' ? '<true/>' : null,
    StandardOutPath: text(join(base, 'logs/app.log')),
    StandardErrorPath: text(join(base, 'logs/app.log')),
    ...keys,
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(all)
  .filter(([, v]) => v !== null)
  .map(([k, v]) => `  <key>${k}</key>${v}`)
  .join('\n')}
</dict></plist>
`;
}

/** Installs it under `home`; `app` changes fields of app.json. Returns the launchd file's path. */
export function installStandIn(
  home: string,
  { runs = 'on-demand', folder = 'app', app = {}, keys = {} }: StandIn = {},
): string {
  const base = join(home, '.standin');
  const version = join(base, folder);
  for (const dir of [version, join(base, 'logs'), join(home, 'Library/LaunchAgents')])
    mkdirSync(dir, { recursive: true, mode: 0o755 });
  const node = standInNode(home);
  mkdirSync(join(home, 'bin'), { recursive: true, mode: 0o755 });
  if (!existsSync(node)) writeFileSync(node, '', { mode: 0o755 });
  for (const file of FILES) {
    cpSync(join(import.meta.dirname, file), join(version, file));
    chmodSync(join(version, file), 0o644);
  }
  const manifest = { ...(JSON.parse(readFileSync(join(version, 'app.json'), 'utf8')) as object), runs, ...app };
  writeFileSync(join(version, 'app.json'), JSON.stringify(manifest, null, 2), { mode: 0o644 });
  const agent =
    runs === 'always' ? join(home, 'Library/LaunchAgents/com.voidbrain.standin.plist') : join(base, 'agent.plist');
  writeFileSync(agent, standInAgent(home, { runs, folder, keys }), { mode: 0o600 });
  return agent;
}
