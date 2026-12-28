import { readConfig, readModelKey } from './config.ts';

/**
 * F-011-T20: the ways Misato can plan one request, by the name that a panel asks for and an answer tells. The base's own
 * setting (`models.roles.misato.route`) counts where a request names none. One is added here: its name, when this base
 * offers it, and in the brain the route it runs on; panels then show it by themselves.
 */
export const MISATO_ROUTES = ['local', 'claude-api'] as const;
export type MisatoRoute = (typeof MISATO_ROUTES)[number];

export const isMisatoRoute = (name: unknown): name is MisatoRoute =>
  (MISATO_ROUTES as readonly unknown[]).includes(name);

/** The route of the brain that a named one runs on. */
export const brainRoute = (name: MisatoRoute): 'local' | 'cloud' => (name === 'local' ? 'local' : 'cloud');
/** The name of the route that a model call used. */
export const routeName = (used: 'local' | 'cloud'): MisatoRoute => (used === 'local' ? 'local' : 'claude-api');

/**
 * What this base can be asked for now, in the order a panel shows it. None while another main base answers: the choice
 * does not reach it. It says what is set up; a limit or a rule can still refuse a question, and then says why.
 */
export async function offeredRoutes(home: string, main?: () => Promise<string | undefined>): Promise<MisatoRoute[]> {
  const { base, models } = readConfig(home);
  const other = await main?.();
  if (other && other !== base.id) return [];
  const offered: Record<MisatoRoute, boolean> = {
    local: !!models.local,
    'claude-api': !!models.cloud?.enabled && !!readModelKey(home),
  };
  return MISATO_ROUTES.filter((name) => offered[name]);
}
