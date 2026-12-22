import { Service, computed, inject, signal } from '@angular/core';
import { reorderOutcome } from '../../src/solution-order.ts';
import {
  isStalePositionsMessage,
  type Positions,
  type PositionsRequest,
  type PositionsView,
} from '../../src/workshop-positions.ts';
import type { AreaEditRequest } from '../../src/area-edit.ts';
import { Language } from './language.ts';
import { oneAtATime } from './one-at-a-time.ts';
import { Session } from './session.ts';
import { WorkshopStatus } from './workshop-status.ts';

/** As the order draft (workshop-v2.md, "Where state lives"): a draft untouched this long is committed by itself. */
const QUIET_COMMIT_MS = 15 * 60_000;

/**
 * F-164-T26, F-164-T41: the positions draft (Now pins, each area's positions, the area order), shared by the Arrange
 * lane and the cards' move buttons so it outlives the side column. Every change saves the draft in NERV at once;
 * Commit positions, or 15 quiet minutes, sends it as one coordinator PR behind the Orange card.
 */
@Service()
export class PositionsDraft {
  private readonly t = inject(Language).t;
  private readonly session = inject(Session);
  readonly view = signal<PositionsView | null>(null);
  readonly draft = signal<PositionsRequest | null>(null);
  readonly state = signal<'idle' | 'saving' | 'waiting' | 'done' | 'error'>('idle');
  readonly message = signal('');
  readonly prUrls = signal<string[]>([]);
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  /** B-320: the last save sent; the next goes once it is answered, so an older draft never lands after a newer one. */
  private lastSave: Promise<unknown> = Promise.resolve();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pending: {
    sortieId: string;
    actionId: string;
    approvalId: string;
    after: number;
    done: () => Promise<void>;
  } | null = null;

  private readonly readyView = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  });
  readonly positions = computed<Positions>(
    () => this.draft()?.positions ?? this.readyView()?.positions ?? { now: [], areas: {} },
  );
  readonly areaOrder = computed(() => this.draft()?.areaOrder ?? this.readyView()?.areaOrder ?? []);
  readonly busy = computed(() => this.state() === 'saving' || this.state() === 'waiting');
  private readonly status = inject(WorkshopStatus);
  /** F-196-T02: why the positions and area PRs wait (the index shown is stale), else empty; the draft stays. */
  readonly waits = computed(() => (this.status.stale() ? this.t().liStaleWaits : ''));

  /** F-164-T41: reads the positions once (a card's move needs them); true when they are ready. */
  async ready(): Promise<boolean> {
    if (!this.view()) await this.load();
    return this.view()?.state === 'ready';
  }

  /** F-164-T41: on opening the Workshop, a draft saved earlier is read back so the numbers follow it. */
  async restore(): Promise<void> {
    if (this.view()) return;
    try {
      const saved = (await this.session.request('live-index/positions/draft')) as { draft: unknown };
      if (saved.draft) await this.load();
    } catch {
      /* No saved draft can be read: the views follow the placement. */
    }
  }

  /** Reads the positions from origin and the saved draft; a draft made on other bases is dropped (main moved on). */
  async load(): Promise<void> {
    try {
      const view = (await this.session.request('live-index/positions')) as PositionsView;
      this.view.set(view);
      const saved = (await this.session.request('live-index/positions/draft')) as {
        draft: { request: PositionsRequest } | null;
      };
      const d = saved.draft?.request ?? null;
      if (d && view.state === 'ready' && d.positionsBase === view.positionsBase && d.areasBase === view.areasBase)
        this.draft.set(d);
      else if (d) {
        await this.session.request('live-index/positions/draft', { method: 'DELETE' });
        this.state.set('error');
        this.message.set(this.t().wgPosStale);
      }
    } catch (e) {
      this.view.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  async save(change: { positions?: Positions; areaOrder?: string[] }): Promise<void> {
    const v = this.readyView();
    if (!v) return;
    const request: PositionsRequest = {
      positions: change.positions ?? this.positions(),
      positionsBase: v.positionsBase,
      areaOrder: change.areaOrder ?? this.areaOrder(),
      areasBase: v.areasBase,
    };
    this.draft.set(request);
    if (this.state() === 'done' || this.state() === 'error') this.state.set('idle');
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    try {
      const put = this.lastSave.then(() =>
        this.session.request('live-index/positions/draft', { method: 'PUT', body: JSON.stringify(request) }),
      );
      this.lastSave = put.catch(() => undefined);
      await put;
      this.quietTimer = setTimeout(() => {
        this.quietTimer = null;
        if (this.state() === 'idle') void this.commit();
      }, QUIET_COMMIT_MS);
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'Request failed');
    }
  }

  async drop(): Promise<void> {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    this.draft.set(null);
    this.state.set('idle');
    await this.session.request('live-index/positions/draft', { method: 'DELETE' });
  }

  /** Checks the draft against origin, then opens the PR behind the owner's Orange card. */
  async commit(): Promise<void> {
    const request = this.draft();
    if (!request || this.waits()) return;
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    await this.gate('live-index/positions/propose', request, 'solution.positions_pr', async () => {
      this.draft.set(null);
      await this.session.request('live-index/positions/draft', { method: 'DELETE' });
    });
  }

  /** F-164-T27: an area edit, checked by the coordinator's area-edit job, then its PRs behind the Orange card. */
  async editArea(request: AreaEditRequest): Promise<void> {
    if (this.waits()) return;
    await this.gate('live-index/areas/propose', request, 'solution.area_edit_pr', async () => {});
  }

  /** Proposes, asks for the owner's Orange card, then waits for the PR links (or the refusal) in the sortie events. */
  private async gate(propose: string, request: unknown, tool: string, done: () => Promise<void>): Promise<void> {
    this.state.set('saving');
    this.prUrls.set([]);
    try {
      const proposal = (await this.session.request(propose, { method: 'POST', body: JSON.stringify(request) })) as
        { ok: true; title: string } | { ok: false; message: string };
      if (!proposal.ok) return this.fail(proposal.message);
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({ request: proposal.title, tool, args: request, stage: 'production' }),
      })) as {
        outcome: string;
        sortieId: string;
        actionId: string;
        approvalId?: string;
        reason?: string;
        result?: unknown;
      };
      if (act.outcome === 'grant') return void this.finish(prLinks(act.result), done);
      if (act.outcome === 'approval' && act.approvalId) {
        this.pending = { sortieId: act.sortieId, actionId: act.actionId, approvalId: act.approvalId, after: 0, done };
        this.state.set('waiting');
        this.pollTimer = setInterval(() => void this.pollOnce(), 3000);
        return;
      }
      this.fail(act.reason ?? 'the change was refused');
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'Request failed');
    }
  }

  private readonly pollOnce = oneAtATime(() => this.poll());
  private async poll(): Promise<void> {
    const p = this.pending;
    if (!p) return;
    try {
      const events = (await this.session.request(`sorties/${p.sortieId}/events?after=${p.after}`)) as {
        sequence: number;
        kind: string;
        actionId: string | null;
        payload: unknown;
      }[];
      if (this.pending !== p) return;
      if (events.length) p.after = Math.max(...events.map((e) => e.sequence));
      const outcome = reorderOutcome(events, p.actionId, p.approvalId);
      const result = (
        events.find((e) => e.actionId === p.actionId && e.kind === 'action.done')?.payload as
          { result?: unknown } | undefined
      )?.result;
      if (outcome.state === 'done') await this.finish(prLinks(result), p.done);
      else if (outcome.state === 'failed') this.fail(outcome.message);
      else if (outcome.state === 'rejected') this.fail(this.t().liOrderRejected);
      else if (outcome.state === 'expired') this.fail(this.t().liOrderExpired);
    } catch {
      /* A failed poll keeps waiting; the next one retries. */
    }
  }

  private stop(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.pending = null;
  }

  private async finish(urls: string[], done: () => Promise<void>): Promise<void> {
    this.stop();
    this.prUrls.set(urls);
    this.state.set('done');
    await done();
  }

  private fail(message: string): void {
    this.stop();
    this.state.set('error');
    if (isStalePositionsMessage(message)) {
      this.message.set(this.t().wgPosStale);
      this.view.set(null);
      this.draft.set(null);
      void this.session.request('live-index/positions/draft', { method: 'DELETE' }).then(() => this.load());
    } else this.message.set(message);
  }
}

/** The PR links an action's result names: `prUrls` (one per repository) or the single `prUrl`. */
function prLinks(result: unknown): string[] {
  const r = (result ?? {}) as { prUrl?: unknown; prUrls?: unknown };
  const urls = Array.isArray(r.prUrls) ? r.prUrls : [r.prUrl];
  return urls.filter((u): u is string => typeof u === 'string' && /^https:\/\/\S+$/.test(u));
}
