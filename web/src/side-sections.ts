/**
 * F-164-T69, F-164-T42: which of the Workshop's side column sections are open, kept on this device. Now and Areas
 * start open; Done, Runway and Arrange start folded. F-166-T31: the Summary tab's Charts, Projects and Areas too, open.
 * F-164-T81: Queues starts folded, so the side column still fits.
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
