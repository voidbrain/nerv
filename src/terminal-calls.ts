import type { Runtime } from './runtime.ts';
import type { Terminals } from './terminals.ts';

type Deps = ConstructorParameters<typeof Terminals>[0];

/** What the terminals keep in the database, through the nervous process. */
export const terminalCalls = (
  runtime: Runtime,
): Pick<Deps, 'record' | 'open' | 'layouts' | 'commands' | 'talk' | 'selection'> => ({
  record: {
    open: (opening) => runtime.recordTerminalOpen(opening),
    close: (end) => runtime.recordTerminalClosed(end),
    unknown: (info) => runtime.recordTerminalUnknown(info),
  },
  open: {
    list: () => runtime.openTerminals(),
    save: (entry) => runtime.saveOpenTerminal(entry),
    forget: (id) => runtime.forgetOpenTerminal(id),
  },
  talk: (note) => runtime.nervous.call('terminal.talk', { ...note }),
  selection: (note) => runtime.nervous.call('terminal.selection', { ...note }),
  layouts: {
    read: (device) => runtime.terminalLayout(device),
    save: (device, windows) => runtime.saveTerminalLayout(device, windows),
  },
  commands: {
    used: () => runtime.terminalCommandsUsed(),
    use: (line) => runtime.terminalCommandUsed(line),
  },
});
