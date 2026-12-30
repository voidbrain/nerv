/**
 * F-256-T16: every word the researcher may send out, for each project, and the public repositories whose releases it
 * reads. It is data in a public repository on purpose: a search is one of these lines and nothing else, so no name,
 * code or private text can get into one. `searchProblem` refuses a line that names a project. A project without a
 * line here is not researched, and says so. Plain TypeScript.
 */
export interface ResearchTopic {
  /** What the project is, in general words: the model reads it, GitHub does not. */
  about: string;
  /** Searches on GitHub for projects that do the same. */
  searches: readonly string[];
}

export const RESEARCH_TOPICS: Readonly<Record<string, ResearchTopic>> = {
  blocks: { about: 'Small shared Node packages in TypeScript.', searches: ['web push typescript node library'] },
  blueprints: {
    about: 'Versioned designs of things one builds: parts lists, part files by revision, wiring, notes.',
    searches: ['open hardware bill of materials versioning', 'build123d parametric parts'],
  },
  bricks: {
    about: 'A shared Angular library of interface parts with tokens and themes.',
    searches: ['angular component library signals', 'design tokens component catalogue'],
  },
  clay: {
    about: 'Mocks and boards drawn with real interface parts, edited by people and agents.',
    searches: ['whiteboard infinite canvas typescript', 'sketch to user interface components'],
  },
  coordinator: {
    about: 'One read-only view and order of the backlogs of many repositories.',
    searches: ['multi repository backlog dashboard', 'markdown backlog git agents'],
  },
  fpvbuddy: {
    about: 'Keeps a drone pilot’s batteries, drones and spare parts.',
    searches: ['fpv drone battery log', 'drone inventory maintenance tracker'],
  },
  'gauntlet-protocol': {
    about: 'Tests of models and agents with bounded runs and independent evidence.',
    searches: ['llm agent evaluation framework typescript', 'local model benchmark harness'],
  },
  grover: {
    about: 'A local controller for a home hydroponic grow: lights, tanks, feeding by growth phase.',
    searches: ['hydroponics controller raspberry pi', 'nutrient dosing ph ec controller'],
  },
  hobo: {
    about: 'A personal trip planner: places, trips, routes and variants, on one’s own machine.',
    searches: ['self hosted trip planner', 'travel itinerary planner open source'],
  },
  nerv: {
    about: 'A personal assistant that runs on one’s own machines, with approvals, schedules and coding agents.',
    searches: ['local first personal ai assistant', 'coding agent orchestrator approvals'],
  },
  openbando: {
    about: 'A map of places to fly small drones, with flight videos and three-dimensional sites.',
    searches: ['fpv drone spots map', 'gaussian splatting web viewer'],
  },
  'project-harness': {
    about: 'Shared rules, checks and backlog tools for coding agents in many repositories.',
    searches: ['coding agent rules template', 'agents md checks harness'],
  },
};

/** The public repository of each package whose new versions are worth reading; the project's own list says if it is used. */
export const RELEASES_OF: Readonly<Record<string, string>> = {
  '@angular/core': 'angular/angular',
  typescript: 'microsoft/TypeScript',
  '@playwright/test': 'microsoft/playwright',
  '@modelcontextprotocol/server': 'modelcontextprotocol/typescript-sdk',
  '@anthropic-ai/claude-agent-sdk': 'anthropics/claude-agent-sdk-typescript',
  leaflet: 'Leaflet/Leaflet',
  three: 'mrdoob/three.js',
  vitest: 'vitest-dev/vitest',
  eslint: 'eslint/eslint',
};

/** Why a line may not be sent; null when it may. `names`: what belongs to us, as the projects are called. */
export function searchProblem(search: string, names: readonly string[]): string | null {
  if (!/^[a-z0-9]+(?: [a-z0-9]+){1,7}$/.test(search)) return 'a search is two to eight plain lower-case words';
  const own = names.find((n) => search.split(' ').includes(n) || search.includes(n.replaceAll('-', ' ')));
  return own ? `it names ${own}` : null;
}
