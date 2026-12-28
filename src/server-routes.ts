import { handleActivityRoutes } from './server-routes-activity.ts';
import { handleLiveIndexRoutes } from './server-routes-live-index.ts';
import { handleQueueRoutes } from './server-routes-queues.ts';
import { handleWorkshopRoutes } from './server-routes-workshop.ts';
import { handleListRoutes } from './server-routes-lists.ts';
import { handleOwnerRoutes } from './server-routes-owner.ts';
import { handleCodingRoutes } from './server-routes-coding.ts';
import { handleSettingsRoutes } from './server-routes-settings.ts';
import { handleChatRoutes } from './server-routes-chat.ts';
import { handleReminderRoutes } from './server-routes-reminders.ts';
import { handleStatusRoutes } from './server-routes-status.ts';
import { handleGitSettingsRoutes } from './server-routes-git-settings.ts';
import { handlePrintRoutes } from './server-routes-prints.ts';
import type { RouteContext } from './server-route-context.ts';

const AREAS: ReadonlyArray<(c: RouteContext) => Promise<boolean>> = [
  handleActivityRoutes,
  handleLiveIndexRoutes,
  handleQueueRoutes,
  handleGitSettingsRoutes,
  handleWorkshopRoutes,
  handleListRoutes,
  handleOwnerRoutes,
  handleCodingRoutes,
  handleSettingsRoutes,
  handleChatRoutes,
  handleReminderRoutes,
  handleStatusRoutes,
  handlePrintRoutes,
];

/** The routes of every area after the terminals and the files, in order; the first to answer ends the search. */
export async function handleAreaRoutes(c: RouteContext): Promise<boolean> {
  for (const area of AREAS) if (await area(c)) return true;
  return false;
}
