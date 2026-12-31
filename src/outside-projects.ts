/**
 * F-256-T24: `outsideProjects` of config.json, what the owner keeps outside every project: a repository with the reason,
 * and a setting with who looks at it and how often. It stays in NERV's own folder, because a name can be private. Plain
 * TypeScript.
 */
import { RHYTHMS, type Rhythm } from './duty-types.ts';

export interface OutsideProjects {
  /** Left out of the projects on purpose: the reason by the name of the repository. */
  repositories?: Record<string, string>;
  /** By the name of the setting: the role that looks at it (src/keeper-roles.ts), and how often. */
  settings?: Record<string, { who: string; when: Rhythm }>;
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const isLook = (v: unknown) =>
  isMap(v) && Object.keys(v).sort().join() === 'when,who' && isText(v['who']) && RHYTHMS.includes(v['when'] as Rhythm);

export function validateOutsideProjects(value: unknown): OutsideProjects {
  const { repositories = {}, settings = {}, ...other } = isMap(value) ? value : { other: value };
  if (
    Object.keys(other).length ||
    !isMap(repositories) ||
    !isMap(settings) ||
    !Object.values(repositories).every(isText) ||
    !Object.values(settings).every(isLook)
  )
    throw new Error(
      `Invalid outsideProjects: {"repositories": {"name": "the reason"}, "settings": {"name": {"who": a role, "when": ${RHYTHMS.join(', ')}}}}.`,
    );
  return { repositories, settings } as OutsideProjects;
}
