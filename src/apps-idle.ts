import type { AppRunner } from './apps-launchd.ts';

export class IdleWatch {
  constructor(_runner: AppRunner) {}
  async check(): Promise<void> {}
}
