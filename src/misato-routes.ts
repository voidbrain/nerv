/**
 * F-011-T20: the ways Misato can plan one request, by the name that a panel asks for and an answer tells. The base's own
 * setting (`models.roles.misato.route`) counts where a request names none. One is added here by its
 * name, in `offered-routes.ts` with when this base offers it, and in the brain with the route it runs on; panels then
 * show it by themselves. No imports: the dashboard's build and the RPC schemas read this too.
 */
export const MISATO_ROUTES = ['local', 'claude-api'] as const;
export type MisatoRoute = (typeof MISATO_ROUTES)[number];

export const isMisatoRoute = (name: unknown): name is MisatoRoute =>
  (MISATO_ROUTES as readonly unknown[]).includes(name);

/** The route of the brain that a named one runs on. */
export const brainRoute = (name: MisatoRoute): 'local' | 'cloud' => (name === 'local' ? 'local' : 'cloud');
/** The name of the route that a model call used. */
export const routeName = (used: 'local' | 'cloud'): MisatoRoute => (used === 'local' ? 'local' : 'claude-api');
