/**
 * F-130-T10: Kaji's watermelons, the skills section of the workspace, ported from the old dashboard's renderSkills so
 * both read GET /api/skills the same way: one row per skill version under its stage tab (seed, sprout, ripe, dropped),
 * each tab with its count, Eva words or plain words, Italian and English. Plain TypeScript, no framework.
 */
export type SkillsLanguage = 'en' | 'it';
export type SkillsStage = 'seed' | 'sprout' | 'ripe' | 'dropped';
export const SKILL_STAGES: readonly SkillsStage[] = ['seed', 'sprout', 'ripe', 'dropped'];

export interface SkillRow {
  key: string;
  name: string;
  status: string;
  title: string;
  evaluation: string;
}

export type SkillsView =
  | { state: 'reading' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; counts: Record<SkillsStage, number>; rows: Record<SkillsStage, SkillRow[]>; empty: boolean };

const WORDS = {
  en: {
    eva: {
      title: "Kaji's watermelons · skills",
      stages: 'seed → sprout → ripe',
      seed: 'Seed',
      sprout: 'Sprout',
      ripe: 'Ripe',
      dropped: 'Dropped',
    },
    simple: {
      title: 'Skills',
      stages: 'create → try → use',
      seed: 'Create',
      sprout: 'Try',
      ripe: 'Use',
      dropped: 'Dropped',
    },
    reading: 'Reading the skills…',
    none: 'No skills yet. Create one with nerv skills stage <package.json>',
    noneHere: 'No skill at this stage.',
    notEvaluated: 'not evaluated yet',
    evaluated: (w: number, b: number, t: number, h: number, hc: number) =>
      `with the skill ${w}/${t} · without ${b}/${t} · held out ${h}/${hc}`,
    regressed: (n: number) => ` · ${n} regressed`,
  },
  it: {
    eva: {
      title: 'Le angurie di Kaji · skill',
      stages: 'seme → germoglio → matura',
      seed: 'Seme',
      sprout: 'Germoglio',
      ripe: 'Matura',
      dropped: 'Scartata',
    },
    simple: {
      title: 'Skill',
      stages: 'crea → prova → usa',
      seed: 'Crea',
      sprout: 'Prova',
      ripe: 'Usa',
      dropped: 'Scartata',
    },
    reading: 'Lettura delle skill…',
    none: 'Nessuna skill per ora. Creane una con nerv skills stage <package.json>',
    noneHere: 'Nessuna skill in questa fase.',
    notEvaluated: 'non ancora valutata',
    evaluated: (w: number, b: number, t: number, h: number, hc: number) =>
      `con la skill ${w}/${t} · senza ${b}/${t} · esclusi ${h}/${hc}`,
    regressed: (n: number) => ` · ${n} peggiorati`,
  },
} as const;

/** The section's title, stage line and tab words, in the Eva voice or the plain one. */
export function skillsWords(language: SkillsLanguage, eva: boolean) {
  const w = WORDS[language];
  return { ...(eva ? w.eva : w.simple), reading: w.reading, none: w.none, noneHere: w.noneHere };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** GET /api/skills (or its failure) as the tabs show it; null before the first answer. */
export function skillsView(body: unknown, language: SkillsLanguage, failure?: string): SkillsView {
  if (failure) return { state: 'failed', message: failure };
  const skills = (body as { skills?: unknown } | null)?.skills;
  if (!Array.isArray(skills)) return { state: 'reading' };
  const w = WORDS[language];
  const counts = { seed: 0, sprout: 0, ripe: 0, dropped: 0 } as Record<SkillsStage, number>;
  const rows = { seed: [], sprout: [], ripe: [], dropped: [] } as Record<SkillsStage, SkillRow[]>;
  for (const skill of skills as { id?: unknown; title?: unknown; versions?: unknown }[]) {
    if (!skill || typeof skill.id !== 'string' || !Array.isArray(skill.versions)) continue;
    for (const v of skill.versions as {
      version?: unknown;
      status?: unknown;
      stage?: unknown;
      evaluation?: unknown;
    }[]) {
      const stage = v?.stage as SkillsStage;
      if (!SKILL_STAGES.includes(stage) || typeof v.version !== 'string') continue;
      const e = v.evaluation as Record<string, unknown> | undefined;
      const evaluation = e
        ? w.evaluated(
            num(e.withSkillPassed),
            num(e.baselinePassed),
            num(e.totalCases),
            num(e.holdoutPassed),
            num(e.holdoutCases),
          ) + (num(e.regressions) ? w.regressed(num(e.regressions)) : '')
        : w.notEvaluated;
      counts[stage] += 1;
      rows[stage].push({
        key: `${skill.id}@${v.version}`,
        name: `${skill.id} · ${v.version}`,
        status: typeof v.status === 'string' ? v.status : '',
        title: typeof skill.title === 'string' ? skill.title : skill.id,
        evaluation,
      });
    }
  }
  return { state: 'ready', counts, rows, empty: SKILL_STAGES.every((s) => !counts[s]) };
}
