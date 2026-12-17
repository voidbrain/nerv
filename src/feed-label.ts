/** The words the header line needs; both languages' message sets carry them. */
export interface FeedWords {
  feedConnected: string;
  feedOffline: string;
  feedLive: string;
  feedPolling: string;
  feedPaused: string;
  feedConnecting: string;
}

export interface FeedLabelInput {
  mode: string;
  problem: boolean;
}

/** The header line: the link state and how the feed arrives. */
export function feedLabel(input: FeedLabelInput, words: FeedWords): string {
  const how =
    input.mode === 'stream'
      ? words.feedLive
      : input.mode === 'poll'
        ? words.feedPolling
        : input.mode === 'paused'
          ? words.feedPaused
          : words.feedConnecting;
  return `${input.problem ? words.feedOffline : words.feedConnected} · ${how}`;
}
