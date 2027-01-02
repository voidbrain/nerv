/**
 * `nerv help`: commands grouped by theme, alphabetical within each group, descriptions in one column.
 * `nerv help COMMAND` prints that command's full usage. A test keeps this list in step with the dispatchers.
 */

export interface HelpCommand {
  name: string;
  /** Short argument summary shown in the overview. */
  args?: string;
  about: string;
  /** Full usage lines for `nerv help COMMAND`; defaults to `name args`. */
  usage?: string[];
}

export interface HelpGroup {
  title: string;
  commands: HelpCommand[];
}

export const HELP_GROUPS: HelpGroup[] = [
  {
    title: 'Talk to NERV',
    commands: [
      { name: 'ask', args: '[--cloud] "text"', about: 'One question to the model; local unless --cloud' },
      { name: 'chat', args: '[--as AGENT] "text"', about: 'Chat as you would in Telegram; an agent signs with --as' },
      { name: 'act', args: '"request" TOOL [JSON]', about: 'Propose one tool action through the gate' },
      {
        name: 'job',
        args: 'start REPO STEP-ID --agent claude|claude-sdk|codex|opencode [--model M] | key [status]',
        about:
          'Propose a coding job on one step (it runs in the service after your approval); key sets the API-credit key claude-sdk uses',
      },
      {
        name: 'lane',
        args: 'propose REPO:STEP-ID... --model M (--cap-usd N | --agent opencode --jobs N) [--until HH:MM] | list | revoke ID',
        about:
          'Propose a lane of claude-sdk jobs (dollar cap) or local opencode jobs (job count); it turns on only when you approve its card in Telegram. List lanes, or stop one',
      },
      { name: 'brief', about: 'The morning brief, now' },
      { name: 'chronicle', args: '[DAYS] [--eva]', about: 'What happened on this base' },
    ],
  },
  {
    title: 'Reminders and inbox',
    commands: [
      { name: 'remind', args: '"title" "ISO time+zone"', about: 'Add a reminder' },
      { name: 'list', about: 'Pending reminders' },
      { name: 'cancel', args: 'ID', about: 'Cancel a pending reminder' },
      { name: 'inbox', about: 'Delivered messages' },
      { name: 'tick', about: 'Deliver due reminders now' },
      {
        name: 'resume-intent',
        args: 'list|create|cancel|tick',
        about: 'Work to pick up again later',
        usage: ['resume-intent list [status] | create <intent.json> | cancel <id> [reason] | tick'],
      },
      {
        name: 'session-limit',
        args: 'read|list|record|pause',
        about: "What a session may do now at its subscription's limits; resume one after its reset",
        usage: [
          'session-limit read (free, slow or stop for the 5 hours and the week, with the reset and the age of the reading)',
          'session-limit list | record SESSION REPO BRANCH "ISO reset time+zone" [--prompt TEXT]',
          'session-limit pause SESSION REPO BRANCH NOTE.json (keeps the handoff note in NERV data, takes the reset from the reading, prints the wake-up time)',
          'session-limit wake SESSION TAKER [--owner-answered] (a paused session reads the limits, then takes its pause; exit code 1: it does not go on)',
          'session-limit cancel SESSION (cancels a pause nobody has taken)',
        ],
      },
    ],
  },
  {
    title: 'Approvals and actions',
    commands: [
      { name: 'approvals', about: 'Actions waiting for you' },
      { name: 'approve', args: 'ID', about: 'Approve one' },
      { name: 'reject', args: 'ID', about: 'Reject one' },
      { name: 'events', args: 'SORTIE_ID', about: "A sortie's event history" },
      { name: 'spear', args: 'SORTIE_ID [reason]', about: 'Stop a sortie (Spear of Longinus)' },
      {
        name: 'persona',
        args: 'hitl list|decide · explain',
        about: 'Persona decisions waiting for you',
        usage: ['persona hitl list | persona hitl decide <approvalId> approve|reject | persona explain <ref>'],
      },
    ],
  },
  {
    title: 'Memory and learning',
    commands: [
      {
        name: 'memory',
        args: 'list|add|edit|forget|history|episodes|forget-episode|restore-episode',
        about: 'Confirmed facts and recalled episodes (Lilith)',
        usage: [
          'memory list | add "fact" | edit ID "fact" | forget ID | history ID | episodes | forget-episode ID | restore-episode ID',
        ],
      },
      { name: 'instrumentality', about: 'Run fact consolidation; proposals wait for you' },
      {
        name: 'skills',
        args: 'list|inspect|stage|evaluate|promote|…',
        about: 'Skill packages and their versions',
        usage: [
          'skills list | inspect <id> <version> | stage <package.json>',
          'skills evaluate <id> <version> <suite.json> <model>',
          'skills promote <id> <version> --owner-approved [--model <model>]',
          'skills reconcile-model <new-model> <suites.json> --owner-approved',
          'skills rollback <id> --owner-approved | retire <id> --owner-approved',
        ],
      },
      {
        name: 'voice',
        args: 'parse|eval',
        about: 'Voice transcript parsing',
        usage: ['voice parse <transcript> [it|en] | voice eval <corpus.json>'],
      },
    ],
  },
  {
    title: 'Models, pilots and tools',
    commands: [
      {
        name: 'models',
        args: '[set|cloud|subscription|key]',
        about: 'Which model plays each role',
        usage: [
          'models | models set misato|consultant local MODEL | cloud [haiku|sonnet|opus]',
          'models set casper MODEL | models set consultant off',
          'models subscription on|off (your own Claude subscription, for Misato only) | models set misato subscription [haiku|sonnet|opus]',
          'models cloud on|off [MODEL] | models cloud limit EUROS | models cloud rate EUR_PER_USD | models cloud categories | models cloud allow|deny CATEGORY | models key',
          'models pilot-choice [map=PILOT:PACK,...] [threshold=0.9] [max-age-days=30] [previous=FILE] (proposal only)',
        ],
      },
      {
        name: 'pilots',
        args: '[generic|add|set|pin|rename|retire|…]',
        about: 'Local advisers and their models',
        usage: [
          'pilots | pilots generic MODEL|off',
          'pilots add ID --name NAME --domain "WHAT IT KNOWS" --keywords a,b,c --model MODEL [--role ROLE] …',
          'pilots set|pin|unpin|retire|restore ID … | pilots rename ID NAME',
        ],
      },
      {
        name: 'tools',
        args: '[--names|add|remove|token|grant|revoke|regrant|mine]',
        about: 'MCP servers, their tokens and owner grants',
        usage: [
          'tools | tools --names (server ids, granted tools and coding repositories as JSON, no addresses)',
          'tools add ID COMMAND [ARGS…] | tools remove ID | tools token ID [status]',
          'tools grant SERVER/TOOL [--effect read] [--eva 00|01|02|03] [--allow-tainted] | tools revoke SERVER/TOOL | tools regrant',
          'tools mine ID [off]',
        ],
      },
      {
        name: 'modules',
        args: '[on|off NAME]',
        about: 'Turn a module (an MCP server or a built-in pack) off and on, keeping its grants',
        usage: ['modules | modules on NAME | modules off NAME'],
      },
      {
        name: 'apps',
        args: '[add|add-site|idle|remove ID]',
        about: 'The apps on the Apps page and their state; only you register one, in a terminal',
        usage: [
          'apps | apps list | apps add ID | apps add-site ID --name NAME --url https://… [--icon ICON] [--en TEXT --it TEXT] | apps idle ID MINUTES|always | apps remove ID',
        ],
      },
      {
        name: 'queue',
        args: 'N [freeze STEP… | done STEP | skip STEP | open STEP] [--json]',
        about: "A queue's closed batch: agents read it and write their progress back",
        usage: [
          'queue N [--json] | queue N freeze STEP…',
          'queue N done STEP [--pr N] [--note TEXT] | queue N skip STEP [--too-big] --note TEXT | queue N open STEP',
          'queue N start STEP --runner claude|claude-sdk|antigravity|codex|opencode-local | queue N end',
          'queue N sweep [--json] | queue N sweep done|skip|open --note TEXT | queue N report --file PATH|- | queue N next',
        ],
      },
      {
        name: 'agent',
        args: 'start|beat|end|brief [--name NAME] [--step REPO:ID] | list',
        about: 'An agent outside NERV registers itself: it shows read-only in the coding jobs list until it ends',
        usage: [
          'agent start [--name NAME] [--step REPO:ID] --what WORDS [--pr N] | agent beat [--name NAME] [--step REPO:ID]',
          'agent end [--name NAME] [--step REPO:ID] [--result finished|failed|stopped] | agent list [--json]',
          'agent brief [--name NAME] --step REPO:ID [--what WORDS]: the step with its record, decisions and earlier findings; it also starts the agent on it',
          'It needs a name, a step or both; two agents on one step need names. The same name starting again has gone on to that.',
          'With no beat for 30 minutes it leaves the list and reads "not heard from since". Records stay 30 days.',
        ],
      },
      {
        name: 'review',
        args: 'list | show REPO#N | again REPO#N',
        about:
          "NERV's own reviews of pull requests: how each stands, what one found, and another try of one that failed",
        usage: [
          'review list | review show REPO#N | review again REPO#N',
          'show prints every finding, the security ones too, which are never on GitHub: keep them there.',
          'again starts only a review that failed; one with a verdict is final for its commit.',
        ],
      },
      {
        name: 'mcp-queue',
        args: '--queue N [--step REPO:ID] [--home PATH]',
        about: "A queue's batch and progress over MCP on stdio, for an agent's own MCP client to start",
      },
      { name: 'seats', args: '[check | key SEAT-ID]', about: 'MAGI seats and their keys' },
      { name: 'printer', args: 'code', about: "The LAN printer's access code, typed hidden (prints.printer)" },
      {
        name: 'placement',
        args: 'plan PROBE.json | run PROBE.json --execute | report EVIDENCE.json',
        about: 'Plan or run a bounded P2–P4 placement probe, or report on placement evidence',
      },
      {
        name: 'engines',
        args: 'ACTION --spec FILE',
        about: 'Local inference engines',
        usage: ['engines <status|start|stop|install|uninstall|reconcile> --spec FILE'],
      },
      { name: 'bom', about: 'Runtime bill of materials: version, models found' },
      { name: 'circuits', args: 'list | rearm CHANNEL', about: 'Channel circuit breakers' },
    ],
  },
  {
    title: 'Isolated execution and automation',
    commands: [
      {
        name: 'eva',
        args: 'classes|limits|admit|jobs|…',
        about: 'EVA isolation classes and jobs',
        usage: [
          'eva classes | eva limits | eva job-user [<user> <folder> | off]',
          'eva admit <request.json> | eva run-tools-03 | eva jobs | eva reconcile <jobId> <confirmed>',
        ],
      },
      { name: 'coding-job', args: 'REPO JOB ALLOWLIST', about: 'Run a coding job on an allowed repository' },
      {
        name: 'harness-job',
        args: 'REPO JOB TEMPLATE TAG ALLOWLIST',
        about: 'Apply a pinned harness template tag as a coding job',
      },
      { name: 'headless-resume', args: 'TARGETS.json', about: 'Resume headless sessions' },
      { name: 'quarantine', args: 'fetch|report URL', about: 'Fetch untrusted content into quarantine' },
      {
        name: 'browser-click',
        args: 'CONTROL [--approved]',
        about: 'Click a named control on the allowed browser tab',
      },
      {
        name: 'desktop-click',
        args: 'APP CONTROL [--window=TITLE] [--approved]',
        about: 'Click a named desktop control (macOS)',
      },
      {
        name: 'app-workflow',
        args: 'PLAN.json [--approve=HASH] [--overwrite=PATH]',
        about: 'Show, then run, an open/save-as plan (macOS)',
      },
      { name: 'fpv-read-build', args: 'LINK', about: 'Read a diyfpv.com build into its local build note' },
    ],
  },
  {
    title: 'FPV and making',
    commands: [
      {
        name: 'batteries',
        args: 'list|status|due|resistance|chat|import',
        about: 'FPV batteries: state, cycles, resistance',
        usage: [
          'batteries list | batteries status [--lang it|en] | batteries due [--lang it|en]',
          'batteries resistance <id> <v1,v2,...> | batteries chat <phrase>',
          'batteries import <export.json>',
        ],
      },
      {
        name: 'fleet',
        args: 'drones|parts|spares|import|models|prints',
        about: 'Drones, parts, spares and printed parts',
        usage: [
          'fleet drones | fleet parts <drone> | fleet spares [category]',
          'fleet import <fleet.json>',
          'fleet models | fleet prints <drone|model>',
        ],
      },
      { name: 'card-copy', args: 'MOUNT LABEL RULES.json', about: 'Copy files from a memory card by rules' },
      { name: 'slice', args: 'IN OUT PROFILE ALLOWLIST', about: 'Slice a model for the 3D printer' },
    ],
  },
  {
    title: 'Bases (Kaji line)',
    commands: [
      {
        name: 'kaji',
        args: 'enrol|revoke|main|relocate|drain|standby|adopt|promote|offer|seat|list|export|import',
        about: 'Enrolled bases',
        usage: [
          'kaji enrol BASE-ID "Name" PUBKEY|self ADDRESS | kaji revoke BASE-ID | kaji list',
          'kaji main [BASE-ID] | kaji offer [ACTION…|none] | kaji seat BASE-ID shadow|veto|off',
          'kaji export [FILE] | kaji import FILE --root FINGERPRINT',
          'kaji relocate BASE-ID [FILE] [--revoke LOST-ID] | kaji drain [RECEIPT] [--relocation FILE] | kaji standby [BASE-ID]',
          'kaji promote [--drain-receipt RECEIPT] [--relocation FILE] | kaji adopt (a main from before relocation)',
        ],
      },
      {
        name: 'nodes',
        args: 'discover|inspect|plan|lifecycle-*|…',
        about: 'Find, set up and update bases',
        usage: [
          'nodes discover | inspect | plan | update-check | upgrade-rehearse --backup DIR',
          'nodes lifecycle-inspect --action install|update|start|stop|uninstall --out PLAN.json',
          'nodes lifecycle-apply --plan PLAN.json --confirm DIGEST | lifecycle-status --digest DIGEST',
          'nodes lifecycle-plan | lifecycle-recover | lifecycle-recovery-check | lifecycle-release',
          'nodes node-runtime-plan | node-runtime-activate | node-runtime-recover',
        ],
      },
      {
        name: 'workers',
        args: 'pending|history|held|result|…',
        about: 'Work sent to other bases',
        usage: [
          'workers pending | history | held | result ID | release ID',
          'workers cancel ID | cancel-outbox ID | retry-outbox ID | abandon-outbox ID',
        ],
      },
    ],
  },
  {
    title: 'Service and updates',
    commands: [
      { name: 'serve', about: 'Run NERV in the foreground' },
      { name: 'launch', about: 'Run NERV and open the dashboard' },
      {
        name: 'service',
        args: 'install|start|stop|restart|status|uninstall|launcher|move [--to PATH] [--yes]',
        about:
          'The background service; stop also ends the terminals of the Coding page, restart leaves them; launcher rewrites the nerv command; move runs it from its own install folder',
      },
      { name: 'reload', about: 'Make the running service re-read its configuration' },
      {
        name: 'silent-look',
        args: '[on | off | test]',
        about:
          'One look from outside NERV: a message on this machine when NERV did no round for an hour (exit 1); on and off set and remove its hourly timer (macOS, Windows), test shows the message; starts nothing',
      },
      {
        name: 'update',
        args: '[--check | --release-stop FENCE | --confirm-running FENCE]',
        about: 'Update the install folder to origin/main; --check only reports',
        usage: [
          'update --check (up to date, or behind origin/main by N commits; changes nothing)',
          'update (fetch into the install folder, stop, lifecycle update: backup, rehearsal, build, start, verify)',
          'update --release-stop FENCE (release a stop that did not finish once nothing it planned is alive, then update)',
          'update --confirm-running FENCE (close an uncertain update of a running NERV after a fresh health check; stops nothing)',
        ],
      },
      { name: 'doctor', about: 'Check this installation' },
      {
        name: 'landing',
        about: 'What lands by itself in each project, why the rest waits, and what is stuck',
      },
      {
        name: 'plan',
        args: 'add|change|move|show',
        about: 'Record a step change before its PR merges; the Workshop shows a move or new title',
        usage: [
          'plan add <id> <title> [--after <id>] [--base FILE]',
          'plan change <id> <title> [--base FILE]',
          'plan move <id> [--after <id>] [--base FILE]',
          'plan show [--base FILE]',
        ],
      },
      { name: 'services', about: 'Public status of GitHub, Anthropic, OpenAI, Tailscale and npm' },
      {
        name: 'update-policy',
        args: 'on|off|status',
        about: 'Automatic updates',
        usage: ['update-policy <on|off|status> [--channel main] [--target BASE-ID]'],
      },
      {
        name: 'backup',
        args: 'keygen|status|decrypt|restore|drill',
        about: 'Encrypted backups',
        usage: [
          'backup keygen --out PATH (a place off this machine, for example a USB stick)',
          'backup status | backup decrypt COPY --key PATH --out PATH',
          'backup restore COPY --key PATH --target DIR',
          'backup drill [--all] (puts the newest backups back into an empty temporary folder and compares them)',
        ],
      },
    ],
  },
  {
    title: 'Setup, identity and access',
    commands: [
      {
        name: 'init',
        args: '[--base ID --name "Name"] [--fresh]',
        about: 'Set up NERV in this home',
        usage: ['init [--base ID --name "Name"] [--no-model-setup] [--fresh]'],
      },
      { name: 'base', args: '[ID "Name" | pubkey]', about: "This base's identity" },
      {
        name: 'config',
        args: 'get language | set language it|en',
        about: "Read or change this base's settings (language)",
        usage: ['config get language', 'config set language it|en'],
      },
      { name: 'key', args: 'init [--out PATH]', about: 'Create the root key' },
      { name: 'root-migration', args: 'plan|apply|status', about: 'Move to a replacement root key' },
      {
        name: 'credentials',
        args: 'list | rotate admin|telegram|cloud',
        about: 'List secrets (never a value) or rotate one',
      },
      { name: 'telegram', args: 'token | link [CHAT_ID]', about: 'Connect the Telegram bot' },
      {
        name: 'gmail',
        args: 'connect [--compose] [--client-file FILE] | status | disconnect',
        about: 'Connect Gmail (read-only unless --compose)',
      },
      { name: 'native-init', about: 'Set up TLS for the native companion' },
      {
        name: 'pair',
        args: '[label] | --panel NAME [--read-only | --queues --resume] [--host ADDRESS]',
        about: 'Pair a native companion, or a panel on the home Wi-Fi',
      },
      { name: 'clients', about: 'Paired companions and panels' },
      { name: 'revoke', args: 'CLIENT_ID', about: 'Unpair a companion or a panel' },
      { name: 'sessions', args: 'revoke', about: 'Sign out every browser' },
      {
        name: 'devices',
        args: '[list] | revoke NAME|ID',
        about: 'Paired phones and signed-in browsers: list or revoke',
      },
      {
        name: 'open',
        args: '[full | dashboard] [chrome | firefox | safari | edge] [--print] [--phone [--qr] [--url URL]]',
        about: 'Open NERV signed in, in the default browser or the one named; or pair a phone (with a QR)',
      },
    ],
  },
];

const byName = (a: HelpCommand, b: HelpCommand) => a.name.localeCompare(b.name);

/** Wraps `text` to `width`, prefixing continuation lines with `indent` spaces. */
function wrap(text: string, width: number, indent: number): string[] {
  const lead = /^ */.exec(text)![0];
  const lines: string[] = [];
  let line = lead;
  for (const word of text.slice(lead.length).split(/ +/)) {
    if (line.trim() && line.length + 1 + word.length > width) {
      lines.push(line);
      line = ' '.repeat(indent) + word;
    } else line = line.trim() ? `${line} ${word}` : line + word;
  }
  if (line.trim()) lines.push(line);
  return lines;
}

/** The overview: groups in theme order, commands alphabetical, descriptions aligned in one column. */
export function formatHelp(width = 100): string {
  const left = (c: HelpCommand) => `  ${c.name}${c.args ? ` ${c.args}` : ''}`;
  const all = HELP_GROUPS.flatMap((g) => g.commands);
  const column = Math.min(Math.max(...all.map((c) => left(c).length)) + 2, 44);
  const out = ['NERV Agency', '', 'Usage: nerv COMMAND [ARGS]   ·   nerv help COMMAND for full usage'];
  for (const group of HELP_GROUPS) {
    out.push('', group.title);
    for (const c of [...group.commands].sort(byName)) {
      const head = left(c);
      const about = wrap(c.about, width - column, 0).map((l) => ' '.repeat(column) + l);
      if (head.length + 2 <= column) about[0] = head.padEnd(column) + about[0]!.slice(column);
      else out.push(...wrap(head, width, 4));
      out.push(...about);
    }
  }
  return out.join('\n');
}

/** Full usage for one command, or undefined when there is no such command. */
export function formatCommandHelp(name: string, width = 100): string | undefined {
  const c = HELP_GROUPS.flatMap((g) => g.commands).find((x) => x.name === name);
  if (!c) return undefined;
  const usage = c.usage ?? [`${c.name}${c.args ? ` ${c.args}` : ''}`];
  return [`nerv ${c.name}: ${c.about}`, '', ...usage.flatMap((u) => wrap(`  nerv ${u}`, width, 4))].join('\n');
}
