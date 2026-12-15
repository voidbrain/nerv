/**
 * F-185-T28: the card menu's Suggest runner item, pure. The suggestion is fetched when the menu opens, so the item
 * shows a loader, then the runner and its coding-pack cases; it is disabled with its reason when the evidence holds no
 * runner, turns into a check linking the owner's card once posted, and shows an error beside itself.
 */
export type SuggestAnswer =
  | { ok: true; runners: { ref: string; runner: string; evidence: string }[]; passed: number; cases: number }
  | { ok: false; message: string; noRuns?: boolean };

export type SuggestState =
  | { state: 'loading' }
  | { state: 'ready'; runner: string; passed: number; cases: number; refs: string[]; evidence: string }
  | { state: 'already'; runner: string }
  | { state: 'noRuns' }
  | { state: 'none' }
  | { state: 'posting' }
  | { state: 'posted' }
  | { state: 'error'; message: string };

export interface SuggestWords {
  wgSuggestLoading: string;
  wgSuggestReady: string;
  wgSuggestAlready: string;
  wgSuggestNoRuns: string;
  wgSuggestRunPack: string;
  wgSuggestNone: string;
  wgSuggestPosting: string;
  wgSuggestPosted: string;
  wgSuggestError: string;
  wgMenuSuggestRunner: string;
}

/** The state an answer gives: the steps whose runner already is the proposed one are left out. */
export function suggestStateOf(answer: SuggestAnswer, runnerOf: (ref: string) => string | null): SuggestState {
  if (!answer.ok) return answer.noRuns ? { state: 'noRuns' } : { state: 'none' };
  const first = answer.runners[0];
  if (!first) return { state: 'none' };
  const todo = answer.runners.filter((s) => runnerOf(s.ref) !== s.runner);
  if (!todo.length) return { state: 'already', runner: first.runner };
  return {
    state: 'ready',
    runner: first.runner,
    passed: answer.passed,
    cases: answer.cases,
    refs: todo.map((s) => s.ref),
    evidence: first.evidence,
  };
}

/** The menu items for a state: `suggest` posts, `suggest-open` opens the card, `suggest-pack` the coding pack guide. */
export function suggestMenuItems(
  s: SuggestState,
  t: SuggestWords,
): { value: string; label: string; disabled?: boolean }[] {
  switch (s.state) {
    case 'loading':
      return [{ value: 'suggest', label: t.wgSuggestLoading, disabled: true }];
    case 'ready':
      return [
        {
          value: 'suggest',
          label: t.wgSuggestReady
            .replace('{runner}', s.runner)
            .replace('{n}', String(s.passed))
            .replace('{m}', String(s.cases)),
        },
      ];
    case 'already':
      return [{ value: 'suggest', label: t.wgSuggestAlready.replace('{runner}', s.runner), disabled: true }];
    case 'noRuns':
      return [
        { value: 'suggest', label: t.wgSuggestNoRuns, disabled: true },
        { value: 'suggest-pack', label: t.wgSuggestRunPack },
      ];
    case 'none':
      return [{ value: 'suggest', label: t.wgSuggestNone, disabled: true }];
    case 'posting':
      return [{ value: 'suggest', label: t.wgSuggestPosting, disabled: true }];
    case 'posted':
      return [{ value: 'suggest-open', label: t.wgSuggestPosted }];
    case 'error':
      return [
        { value: 'suggest-retry', label: t.wgMenuSuggestRunner },
        { value: 'suggest-error', label: t.wgSuggestError.replace('{message}', s.message), disabled: true },
      ];
  }
}
