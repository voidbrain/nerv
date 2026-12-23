/**
 * F-130-T31: the EVA cages on the workspace: the rows and words of the old dashboard (dashboard.js renderCages and
 * drawHeartbeats) for GET /api/eva/instances. Plain TypeScript, no framework; Italian and English.
 */

/** GET /api/eva/instances, as src/eva-pool.ts answers it: named here, so the page does not compile the pool. */
export interface EvaInstanceInfo {
  jobId: string;
  evaClass: 'eva-00' | 'eva-01' | 'eva-02' | 'eva-03';
  pilot: string | null;
  state: 'running' | 'waiting' | 'uncertain';
  sortieId?: string | null;
}
export interface EvaInstancesSnapshot {
  machines: readonly {
    machineId: string;
    machineName: string;
    self: boolean;
    online: boolean;
    reported: boolean;
    limits?: { instances: number };
    instances: readonly EvaInstanceInfo[];
  }[];
}
export type CagesLanguage = 'en' | 'it';
export type CageTone = 'ok' | 'warn' | 'danger' | 'neutral';

export interface CageJob {
  id: string;
  pilot: string;
  /** The job, its sortie and, with more than one machine, where it runs. */
  line: string;
  state: string;
  tone: CageTone;
}
export interface Cage {
  id: EvaInstanceInfo['evaClass'];
  name: string;
  label: string;
  /** "2 active", "idle", or "offline" when no machine answers. */
  state: string;
  beats: boolean;
  /** Beats a minute: a cage with work beats faster, as on the old page. */
  rate: number;
  jobs: CageJob[];
}
export interface CageMachine {
  id: string;
  name: string;
  online: boolean;
  line: string;
  /** Said when the machine does not report its cages. */
  note: string;
}

const CLASSES = ['eva-00', 'eva-01', 'eva-02', 'eva-03'] as const;
const IDLE_RATE = 54;
const BUSY_RATE = 196;
const TONE: Record<EvaInstanceInfo['state'], CageTone> = { running: 'ok', waiting: 'warn', uncertain: 'danger' };

const WORDS = {
  en: {
    eva: 'EVA cages · heartbeat',
    simple: 'Sandboxes · heartbeat',
    labels: { 'eva-00': 'Shadow', 'eva-01': 'Bounded', 'eva-02': 'Full grant', 'eva-03': 'Quarantine' },
    states: { running: 'RUNNING', waiting: 'WAITING', uncertain: 'UNCERTAIN' },
    active: (n: number) => `${n} active`,
    idle: 'idle',
    offline: 'offline',
    online: 'online',
    empty: 'Empty · no active instances',
    unassigned: 'unassigned',
    thisMachine: 'this machine',
    slots: (n: number, of: number) => `${n}/${of} slots`,
    unreported: 'Not reported by this machine',
    none: 'No machines reported.',
    machines: (n: number) => `${n} ${n === 1 ? 'machine' : 'machines'}`,
    heartbeat: (name: string) => `${name} heartbeat`,
    reading: 'Reading…',
  },
  it: {
    eva: 'Gabbie EVA · battito',
    simple: 'Sandbox · battito',
    labels: { 'eva-00': 'Ombra', 'eva-01': 'Limitata', 'eva-02': 'Permesso pieno', 'eva-03': 'Quarantena' },
    states: { running: 'IN CORSO', waiting: 'IN ATTESA', uncertain: 'INCERTA' },
    active: (n: number) => `${n} ${n === 1 ? 'attiva' : 'attive'}`,
    idle: 'ferma',
    offline: 'non in linea',
    online: 'in linea',
    empty: 'Vuota · nessuna istanza attiva',
    unassigned: 'non assegnata',
    thisMachine: 'questa macchina',
    slots: (n: number, of: number) => `${n}/${of} posti`,
    unreported: 'Questa macchina non lo comunica',
    none: 'Nessuna macchina risponde.',
    machines: (n: number) => `${n} ${n === 1 ? 'macchina' : 'macchine'}`,
    heartbeat: (name: string) => `Battito di ${name}`,
    reading: 'Lettura…',
  },
} as const;

/** The digit of each unit, five rows of three cells, as the old page drew them. */
const DIGITS: Record<Cage['id'], string> = {
  'eva-00': '111101101101111',
  'eva-01': '010110010010111',
  'eva-02': '111001111100111',
  'eva-03': '111001111001111',
};

/**
 * The unit's mark on a 24 by 16 grid, as SVG paths: a mirrored pattern of its own and its digit over it, cell for cell
 * the old page's placeholder(). The page colours them.
 */
export function unitMark(id: Cage['id']): { pattern: string; digit: string } {
  const cell = (x: number, y: number, size = 1) => `M${x} ${y}h${size}v${size}h-${size}z`;
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  let pattern = '';
  for (let y = 1; y < 15; y++)
    for (let x = 1; x < 12; x++) {
      h = (h * 1103515245 + 12345) >>> 0;
      if ((h >> 16) & 1) pattern += cell(x, y) + cell(23 - x, y);
    }
  const digit = [...DIGITS[id]]
    .map((on, i) => (on === '1' ? cell(9 + (i % 3) * 2, 3 + Math.floor(i / 3) * 2, 2) : ''))
    .join('');
  return { pattern, digit };
}

/** The panel's words, with its title in the Eva voice or the plain one. */
export function cagesWords(language: CagesLanguage, eva: boolean) {
  const w = WORDS[language];
  return { ...w, title: eva ? w.eva : w.simple };
}

/** GET /api/eva/instances as the four cages, the machines, and the header's count. */
export function cagesView(body: EvaInstancesSnapshot | null, language: CagesLanguage) {
  const w = WORDS[language];
  const machines = body?.machines ?? [];
  const reported = machines.filter((m) => m.reported);
  const anyOnline = machines.some((m) => m.online);
  const cages = CLASSES.map((id): Cage => {
    const jobs = reported.flatMap((m) =>
      m.instances
        .filter((i) => i.evaClass === id)
        .map((i) => ({
          id: `${m.machineId}:${i.jobId}`,
          pilot: i.pilot || w.unassigned,
          line: [i.jobId, i.sortieId, machines.length > 1 ? `@${m.machineName}` : ''].filter(Boolean).join(' · '),
          state: w.states[i.state],
          tone: TONE[i.state],
          busy: i.state !== 'uncertain',
        })),
    );
    return {
      id,
      name: id.toUpperCase(),
      label: w.labels[id],
      state: !anyOnline ? w.offline : jobs.length ? w.active(jobs.length) : w.idle,
      beats: anyOnline,
      rate: jobs.some((j) => j.busy) ? BUSY_RATE : IDLE_RATE,
      jobs: jobs.map(({ busy: _, ...job }) => job),
    };
  });
  return {
    summary: `${w.active(cages.reduce((n, c) => n + c.jobs.length, 0))} · ${w.machines(machines.length)}`,
    cages,
    machines: machines.map((m): CageMachine => ({
      id: m.machineId,
      name: m.machineName,
      online: m.online,
      line: [
        m.self ? w.thisMachine : m.online ? w.online : w.offline,
        m.limits ? w.slots(m.instances.length, m.limits.instances) : '',
      ]
        .filter(Boolean)
        .join(' · '),
      note: m.reported ? '' : w.unreported,
    })),
  };
}
