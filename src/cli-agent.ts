import { INDEX_CLONES } from './keeper-clones.ts';
import { AGENT_RESULTS, agentRunLine, type AgentResult, type OutsideAgents } from './outside-agents.ts';
import { stepBrief } from './step-brief.ts';

const USAGE =
  'Usage: agent start [--name NAME] [--step REPO:ID] --what WORDS [--pr N] | agent beat [--name NAME] [--step REPO:ID] | ' +
  `agent end [--name NAME] [--step REPO:ID] [--result ${AGENT_RESULTS.join('|')}] | agent list [--json] | ` +
  'agent brief [--name NAME] --step REPO:ID [--what WORDS]';

/** B-368-T04, F-276-T01: `nerv agent`, with which any agent outside NERV registers itself. Returns what to print. */
export async function agentCommand(
  args: readonly string[],
  open: () => OutsideAgents,
  now = new Date(),
): Promise<string> {
  const [sub, ...rest] = args;
  if (sub === 'list' && rest.every((a) => a === '--json')) {
    const runs = open().history(new Date(now.getTime() - 86_400_000), now);
    if (rest.length) return JSON.stringify(runs, null, 2);
    return runs.map((r) => agentRunLine(r, now)).join('\n') || 'No agent outside NERV registered in the last 24 hours.';
  }
  const flag = (name: string) => {
    const i = rest.indexOf('--' + name);
    if (i < 0) return null;
    const v = rest[i + 1];
    if (v === undefined) throw new Error(USAGE);
    rest.splice(i, 2);
    return v;
  };
  const name = flag('name');
  const step = flag('step');
  const what = sub === 'start' || sub === 'brief' ? flag('what') : null;
  if (sub === 'brief') {
    if (rest.length) throw new Error(USAGE);
    // F-256-T85: work outside the queues starts from the plan too.
    if (!step) throw new Error('There is no brief without a step of the plan: give --step REPO:ID.');
    const text = await stepBrief(INDEX_CLONES, step, (title) => open().start(step, what ?? title, null, now, name));
    const who = `${name ? `--name ${JSON.stringify(name)} ` : ''}--step ${step}`;
    return (
      `${text}\n\n## In NERV\n\nNERV shows you on this step. While you work, at least every 20 minutes: ` +
      `nerv agent beat ${who}\nAt the end: nerv agent end ${who} --result ${AGENT_RESULTS.join('|')}`
    );
  }
  const pr = sub === 'start' ? flag('pr') : null;
  const result = (sub === 'end' ? flag('result') : null) ?? 'finished';
  if (rest.length || !(name || step) || !AGENT_RESULTS.includes(result as AgentResult)) throw new Error(USAGE);
  if (sub === 'start' ? what === null : sub !== 'beat' && sub !== 'end') throw new Error(USAGE);
  const agents = open();
  if (sub === 'start') agents.start(step, what!, pr === null ? null : Number(pr), now, name);
  else if (sub === 'beat') agents.beat({ name, step }, now);
  else agents.end({ name, step }, result as AgentResult, now);
  return `${[name, step].filter(Boolean).join(' on ')}: ${sub === 'end' ? result : 'running'}.`;
}
