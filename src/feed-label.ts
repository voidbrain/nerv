/** The words the header's feed line uses (a slice of the page's messages). */
export interface FeedWords {
  notSignedIn: string;
  feedConnected: string;
  feedOffline: string;
  feedLive: string;
  feedPolling: string;
  feedPaused: string;
  feedConnecting: string;
  feedStale: string;
}

/**
 * B-429-T01: the header's feed line. While the Workshop shows the index from the service's last good copy (F-196-T02)
 * the line says so instead of "live"; it reads live again once the index answers.
 */
export function feedLabel(
  t: FeedWords,
  now: { signedIn: boolean; mode: 'idle' | 'paused' | 'stream' | 'poll'; problem: boolean; stale: boolean },
): string {
  if (!now.signedIn) return t.notSignedIn;
  const how = now.stale
    ? t.feedStale
    : now.mode === 'stream'
      ? t.feedLive
      : now.mode === 'poll'
        ? t.feedPolling
        : now.mode === 'paused'
          ? t.feedPaused
          : t.feedConnecting;
  return `${now.problem ? t.feedOffline : t.feedConnected} · ${how}`;
}
