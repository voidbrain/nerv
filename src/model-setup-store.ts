import { updateConfig } from './config.ts';
import { validateModels, type Models } from './model.ts';
import { CHOSEN_MODELS, OLLAMA_URL, defaultModel, detectOllama, planModels } from './model-setup.ts';
/**
 * The node-only half of model setup (F-038): writing the chosen models into config.json. Kept apart from
 * model-setup.ts so the web bundle, which imports that file through the model catalogue, never pulls in config.ts.
 */
/** Writes models into config.json, keeping every other setting; validated before anything is written. */
export function writeModels(home: string, models: Models): void {
  const valid = validateModels(models, true); // planModels checked the new choice
  updateConfig(home, (current) => ({ ...current, models: valid }), {});
}
/** The model step of `init` (F-038): when nothing is set yet and Ollama is running, both roles start on its largest model. */
export async function setupAtInit(
  home: string,
  current: Models,
  url = OLLAMA_URL,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (current.local || current.cloud) return 'Model routes: already set (see them with: models).';
  const found = await detectOllama(url, fetchFn);
  if (!found.reachable) return `Model routes: none yet. ${found.error} Then run: models`;
  const pick = defaultModel(found.models);
  if (!pick)
    return `Ollama is running at ${found.url} but has no models yet: ollama pull ${CHOSEN_MODELS.planner}, then: models set misato ${CHOSEN_MODELS.planner}`;
  // F-126-T04: the chosen models when installed, else the largest one.
  const installed = (name: string) => (found.models.some((x) => x.name === name) ? name : pick);
  const misato = installed(CHOSEN_MODELS.planner),
    casper = installed(CHOSEN_MODELS.code);
  writeModels(
    home,
    planModels(
      current,
      { misato: { route: 'local', model: misato }, casper: { model: casper } },
      found.models.map((x) => x.name),
    ),
  );
  const uses = misato === casper ? `Misato and Casper use ${misato}` : `Misato uses ${misato}, Casper ${casper}`;
  return `Model routes: Ollama at ${found.url} with ${found.models.length} model(s); ${uses}. Change with: models set misato MODEL, models set casper MODEL (or the dashboard's Models panel).`;
}
