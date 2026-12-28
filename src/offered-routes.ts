import { claudeProgram } from './claude-subscription.ts';
import { readConfig, readModelKey } from './config.ts';
import { MISATO_ROUTES, type MisatoRoute } from './misato-routes.ts';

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
    'claude-subscription': !!models.subscription?.enabled && !!claudeProgram(),
  };
  return MISATO_ROUTES.filter((name) => offered[name]);
}
