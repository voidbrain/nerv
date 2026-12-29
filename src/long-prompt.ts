/** A prompt of more than 100,000 tokens, cache reads and writes included, is billed at the long-prompt rates. */
export const isLongPrompt = (input: number, read: number, written: number): boolean => input + read + written > 100_000;
