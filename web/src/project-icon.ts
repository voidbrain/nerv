import { readRepoNames } from '../../src/workshop-cards.ts';
import type { Session } from './session.ts';

/** A project's icon from the live index; empty without one: its name alone stands. */
export async function readProjectIcon(session: Session, repo: string): Promise<string> {
  try {
    const view = (await session.request(`live-index/graph?part=open&repo=${encodeURIComponent(repo)}`)) as {
      graph?: { repos?: unknown };
    };
    return readRepoNames(view.graph?.repos).find((r) => r.id === repo)?.emoji ?? '';
  } catch {
    return '';
  }
}
