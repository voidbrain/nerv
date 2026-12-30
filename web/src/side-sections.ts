/**
 * F-164-T69, F-164-T42: which of the Workshop's side column sections are open, kept on this device. Now and Areas
 * start open; Done, Runway, Arrange and Queues (F-164-T81) start folded. F-166-T31: the Summary tab's Charts, Projects, Rules, Roles and Areas too, open.
 */
export type SideSection =
  | 'now'
  | 'done'
  | 'areas'
  | 'finishedAreas'
  | 'runway'
  | 'arrange'
  | 'queues'
  | 'turnNow'
  | 'summaryCharts'
  | 'summaryProjects'
  | 'summaryRules'
  | 'summaryRoles'
  | 'summaryAreas';

const KEY = 'nerv.workshop.sections';
const DEFAULTS: Record<SideSection, boolean> = {
  now: true,
  done: false,
  areas: true,
  finishedAreas: false,
  runway: false,
  arrange: false,
  queues: false,
  turnNow: true,
  summaryCharts: true,
  summaryProjects: true,
  summaryRules: true,
  summaryRoles: true,
  summaryAreas: true,
};

function stored(): Partial<Record<SideSection, unknown>> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown;
    return v && typeof v === 'object' ? (v as Partial<Record<SideSection, unknown>>) : {};
  } catch {
    return {};
  }
}

export function sectionOpen(section: SideSection): boolean {
  const v = stored()[section];
  return typeof v === 'boolean' ? v : DEFAULTS[section];
}

export function setSectionOpen(section: SideSection, open: boolean): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...stored(), [section]: open }));
  } catch {
    /* Private mode: the choice lasts this page. */
  }
}

/** F-166-T31, F-256-T14, F-256-T15: the Summary tab's sections, each with the name its fold is kept under. */
export const SUMMARY_SECTIONS = {
  charts: 'summaryCharts',
  projects: 'summaryProjects',
  rules: 'summaryRules',
  roles: 'summaryRoles',
  areas: 'summaryAreas',
} as const satisfies Record<string, SideSection>;
export type SummarySection = keyof typeof SUMMARY_SECTIONS;

/** Which of them are open on this device. */
export const summaryFolds = (): Record<SummarySection, boolean> => ({
  charts: sectionOpen('summaryCharts'),
  projects: sectionOpen('summaryProjects'),
  rules: sectionOpen('summaryRules'),
  roles: sectionOpen('summaryRoles'),
  areas: sectionOpen('summaryAreas'),
});

/** Whether the whole side column is hidden on this device. */
export const SIDE_KEY = 'nerv.workshop.sideHidden';
export function readSideHidden(): boolean {
  try {
    return localStorage.getItem(SIDE_KEY) === 'true';
  } catch {
    return false;
  }
}
