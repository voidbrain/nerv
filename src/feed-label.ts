/** The words the header line needs; both languages' message sets carry them. */
export interface FeedWords {
  feedConnected: string;
  feedOffline: string;
  feedLive: string;
  feedPolling: string;
  feedPaused: string;
  feedConnecting: string;
  feedIndexStale: string;
}

export interface FeedLabelInput {
  mode: string;
  problem: boolean;
  /** F-196-T02: the page shows the index's last good copy: the feed is not live for it. */
  indexStale: boolean;
}

/** The header line: the link state and how the feed arrives. */
export function feedLabel(input: FeedLabelInput, words: FeedWords): string {
  const how =
    input.mode === 'stream'
      ? input.indexStale
        ? words.feedIndexStale
        : words.feedLive
      : input.mode === 'poll'
        ? words.feedPolling
        : input.mode === 'paused'
          ? words.feedPaused
          : words.feedConnecting;
  return `${input.problem ? words.feedOffline : words.feedConnected} · ${how}`;
}
