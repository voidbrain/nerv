import { computed, signal, type Signal } from '@angular/core';
import { isAddressGap, type AddressGap } from '../../src/address-gap.ts';
import { baseVersion } from '../../src/base-version.ts';
import { baseAccent, type Accent } from '../../src/dashboard-theme.ts';
import { pairingBase } from '../../src/pairing-address.ts';

/**
 * F-163-T01 (docs/decisions/base-addresses.md): the phone's base switcher. It keeps the last base list it read, asks
 * whether its own base is up, and when it is not says which known base is: a switch is only ever OFFERED, and made on
 * the owner's tap, by navigating to that base's own origin and its own pairing. Nothing but a base id is remembered per
 * device, and no token, session or pairing ticket is sent to another base. Plain class so node tests use fakes.
 */
export const BASES_KEY = 'nerv.bases';
export const CHOICE_KEY = 'nerv.base.choice';
const ALIVE_MS = 3000;
/** F-163-T10: the pages a switch keeps, by name only: what stands behind one belongs to the base it is on. */
const PAGES = ['/coding/jobs', '/coding', '/full', '/workshop', '/gauntlet', '/apps', '/print'];
const samePage = (path: string): string => PAGES.find((p) => path === p || path.startsWith(p + '/')) ?? '/';
const BASE_ID = /^[A-Za-z0-9-]{2,16}$/;

type KeptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** One base of the cached list: its id, name and default colour, whether it served this page, and its dashboard origin if announced. */
export interface KnownBase {
  baseId: string;
  name?: string;
  /** F-163-T07: its dashboards' default colour. */
  accent: Accent;
  self?: boolean;
  dashboard?: string;
}

/** One base in the switcher: the one that served this page, one a tap opens, one that is off, or one with no https address. */
export interface ListedBase extends KnownBase {
  state: 'here' | 'on' | 'off' | 'no-address';
  /** B-644: why it has no https address, if this page's base knows. */
  gap?: AddressGap;
  /** F-163-T02: the version it runs, as the list said it; not kept on the device. */
  version?: string;
}

export interface BaseOffer {
  /** The base this page came from, which is off. */
  off: string;
  offAccent: Accent;
  /** Known bases that answered as up, the remembered choice first. */
  up: { baseId: string; name?: string; accent: Accent; origin: string }[];
}

export interface BaseSwitchDeps {
  fetch: typeof fetch;
  storage(): KeptStorage | undefined;
  /** Opens another base's origin (location.assign). */
  navigate(url: string): void;
  /** The path of this page; without it a switch opens Home. */
  page?(): string;
  /** The protocol of this page: an http base is offered only from an http page (an https page cannot fetch it). */
  protocol: string;
}

export class BaseSwitch {
  private readonly deps: BaseSwitchDeps;
  private readonly list = signal<ListedBase[]>([]);
  /** The enrolled bases of the last list this page read, for the switcher. */
  readonly listed = this.list.asReadonly();
  /** F-163-T07: the default colour of the base that served this page, from the last list this browser kept. */
  readonly accent: Signal<Accent>;

  constructor(deps: BaseSwitchDeps) {
    this.deps = deps;
    const kept = this.known().find((b) => b.self)?.accent;
    this.accent = computed(() => this.list().find((b) => b.self)?.accent ?? kept ?? baseAccent(''));
  }

  /** Whether this page may open the base: an http base only from an http page (an https page cannot ask it). */
  private opens(b: KnownBase): boolean {
    return !!b.dashboard && (b.dashboard.startsWith('https:') || b.dashboard.startsWith(this.deps.protocol));
  }

  /** The owner's tap in the switcher: opens a listed base that is on; any other choice does nothing. */
  choose(baseId: string): void {
    const base = this.list().find((b) => b.baseId === baseId && b.state === 'on');
    if (base) this.go({ baseId, origin: base.dashboard! });
  }

  /** Keeps the list GET /api/bases returned (ids, names, colours and dashboard origins only), for when this base is off. */
  remember(list: unknown): void {
    if (!Array.isArray(list)) return;
    const kept: KnownBase[] = [];
    const listed: ListedBase[] = [];
    for (const b of list as Record<string, unknown>[]) {
      if (!b || typeof b.baseId !== 'string' || !BASE_ID.test(b.baseId) || b.status === 'revoked') continue;
      const dashboard = pairingBase(b.dashboard);
      const base: KnownBase = {
        baseId: b.baseId,
        ...(typeof b.name === 'string' ? { name: b.name.slice(0, 60) } : {}),
        accent: baseAccent(b.baseId, b.accent),
        ...(b.self === true ? { self: true } : {}),
        ...(dashboard ? { dashboard } : {}),
      };
      const version = baseVersion(b.version);
      kept.push(base);
      listed.push({
        ...base,
        state: base.self ? 'here' : !this.opens(base) ? 'no-address' : b.online === false ? 'off' : 'on',
        ...(version ? { version } : {}),
        ...(isAddressGap(b.addressGap) ? { gap: b.addressGap } : {}),
      });
    }
    this.list.set(listed);
    try {
      this.deps.storage()?.setItem(BASES_KEY, JSON.stringify(kept));
    } catch {
      /* storage blocked: no offer when this base is off */
    }
  }

  known(): KnownBase[] {
    try {
      const raw = this.deps.storage()?.getItem(BASES_KEY);
      const list: unknown = raw ? JSON.parse(raw) : [];
      const out: KnownBase[] = [];
      if (Array.isArray(list))
        for (const b of list as Record<string, unknown>[]) {
          if (!b || typeof b.baseId !== 'string' || !BASE_ID.test(b.baseId)) continue;
          const dashboard = pairingBase(b.dashboard);
          out.push({
            baseId: b.baseId,
            ...(typeof b.name === 'string' ? { name: b.name } : {}),
            accent: baseAccent(b.baseId, b.accent),
            ...(b.self === true ? { self: true } : {}),
            ...(dashboard ? { dashboard } : {}),
          });
        }
      return out;
    } catch {
      return [];
    }
  }

  /** The owner's last choice: a base id, nothing else. */
  choice(): string | undefined {
    try {
      const id = this.deps.storage()?.getItem(CHOICE_KEY);
      return id && BASE_ID.test(id) ? id : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether `origin` (empty: this page's own) answers the unauthenticated /api/alive as `base` (any base when omitted). */
  private async alive(origin: string, base?: string): Promise<boolean> {
    try {
      // A simple GET: no preflight, no credentials; ngsw-bypass as a query keeps the service worker out of it.
      const response = await this.deps.fetch(`${origin}/api/alive?ngsw-bypass=true`, {
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(ALIVE_MS),
      });
      if (!response.ok) return false;
      const data = (await response.json()) as { ok?: unknown; base?: unknown };
      return data.ok === true && typeof data.base === 'string' && (base === undefined || data.base === base);
    } catch {
      return false;
    }
  }

  /** Null while this base answers (or nothing known is up); else which base is off and which known bases are up. */
  async offer(): Promise<BaseOffer | null> {
    const known = this.known();
    const home = known.find((b) => b.self);
    if (!home || (await this.alive(''))) return null;
    const chosen = this.choice();
    const candidates = known
      .filter((b) => !b.self && this.opens(b))
      .sort((a, b) => Number(b.baseId === chosen) - Number(a.baseId === chosen));
    const checked = await Promise.all(
      candidates.map(async (b) => ((await this.alive(b.dashboard!, b.baseId)) ? b : null)),
    );
    const up = checked.flatMap((b) =>
      b ? [{ baseId: b.baseId, ...(b.name ? { name: b.name } : {}), accent: b.accent, origin: b.dashboard! }] : [],
    );
    return up.length ? { off: home.baseId, offAccent: home.accent, up } : null;
  }

  /** The owner's tap: remember the base id and open the same page at that base's own origin (its own sign-in; no credential goes along). */
  go(target: { baseId: string; origin: string }): void {
    try {
      this.deps.storage()?.setItem(CHOICE_KEY, target.baseId);
    } catch {
      /* the choice is not remembered; the switch still happens */
    }
    this.deps.navigate(target.origin + samePage(this.deps.page?.() ?? '/'));
  }
}
