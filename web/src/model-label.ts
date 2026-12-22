import { retirement } from '../../src/runner-models.ts';

/** The page's words this needs (web/src/i18n.ts). */
type Words = { qfDefault: string; mdlRetires: string; mdlRetiring: string };

/** F-259-T03: when a deprecated model stops: "retires 2030-06-15", or only that it will when no day is set. */
export function retiresText(retires: { date: string | null } | null | undefined, t: Words): string | undefined {
  if (!retires) return undefined;
  return retires.date ? t.mdlRetires.replace('{date}', retires.date) : t.mdlRetiring;
}

/** A runner's model as the pick lists say it, a deprecated one with its retirement day. */
export function modelLabel(runner: string, model: string, t: Words): string {
  if (model === 'default') return t.qfDefault;
  const retires = retiresText(retirement(runner, model), t);
  return retires ? `${model} (${retires})` : model;
}
