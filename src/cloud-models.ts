/** F-154: the cloud models a role may pick by name (Haiku 5.5, Sonnet 5.5, Opus 5.5; F-259-T01: Opus 5.6 too). Plain
    data: the web app reads it too (F-185-T10). */
export const CLOUD_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5-6'] as const;
export type CloudModel = (typeof CLOUD_MODELS)[number];
/** F-259-T02 (owner, 2026-12-22): the short name opus, and the cloud model when the config names none. */
export const DEFAULT_OPUS: CloudModel = 'claude-opus-5-6';
/** F-213-T02: the models a job on the API credit (claude-sdk) may use: Sonnet for most steps, Haiku for mechanical ones. */
export const SDK_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
