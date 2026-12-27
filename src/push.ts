// F-230-T01: the Web Push protocol (VAPID keys and header, RFC 8291 encryption, send) comes from @voidbrain/web-push;
// payloads, subscriptions, the store and the default subject stay here.
import {
  sendWebPush as sendWithSubject,
  validateVapidSubject as validSubject,
  type PushResult,
} from '@voidbrain/web-push';

export { generateVapidKeys, buildVapidHeader, encryptPayload } from '@voidbrain/web-push';

export interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  created: string;
  userAgent?: string;
}

/** Apple rejects a VAPID `sub` that is not a real https URL or mailto (B-134: `mailto:nerv@agency.local` gave 403 BadJwtToken). */
export const DEFAULT_VAPID_SUBJECT = 'https://github.com/voidbrain/nerv';

/** The package's check, its error naming the config key the owner sets (push.subject). Returns the subject. */
export function validateVapidSubject(value: unknown): string {
  try {
    return validSubject(value);
  } catch {
    throw new Error(
      'Invalid push.subject: an https URL or mailto:name@domain.tld with a real domain (not .local or localhost).',
    );
  }
}

/** What a tap opens: the app, with the receipt for its page to report too (F-130-T44). */
const opens = (receipt?: string) => ({
  default: { operation: 'focusLastFocusedOrOpen', url: receipt ? '/?opened=' + receipt : '/' },
});

/**
 * The reminder push. `receipt` (F-004-T09) is the one-off value the phone's service worker sends back to
 * `POST /api/push/opened` when the owner taps the notification: that open, not the push service's 201, is what keeps
 * the reminder off Telegram.
 */
export function formatReminderPushPayload(
  reminder: { id: string; title: string; due: string },
  receipt?: string,
): {
  notification: {
    title: string;
    body: string;
    icon: string;
    tag?: string;
    data: {
      id: string;
      due: string;
      receipt?: string;
      onActionClick: {
        default: { operation: string; url: string };
      };
    };
  };
} {
  return {
    notification: {
      title: `⏰ ${reminder.title}`,
      body: 'NERV Agency · Promemoria',
      icon: '/icons/icon-192.png',
      ...(receipt ? { tag: 'nerv-push-' + receipt } : {}),
      data: {
        id: reminder.id,
        due: reminder.due,
        ...(receipt ? { receipt } : {}),
        onActionClick: opens(receipt),
      },
    },
  };
}

/** F-133: a brief's push shows its first line as the title and a short cut of the rest; the full text stays in the app. */
export const BRIEF_PUSH_TITLE_MAX = 80;
export const BRIEF_PUSH_BODY_MAX = 240;
const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text);

/**
 * F-133: the push for a brief-kind inbox item (morning brief, update, watch and session-limit notices), in the same
 * shape as a reminder's and with the same one-off receipt, so a tap keeps it off Telegram (F-004-T09's order).
 */
export function formatBriefPushPayload(
  delivery: { id: string; message: string },
  receipt?: string,
): {
  notification: {
    title: string;
    body: string;
    icon: string;
    tag?: string;
    data: { id: string; receipt?: string; onActionClick: { default: { operation: string; url: string } } };
  };
} {
  const lines = delivery.message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    notification: {
      title: cut(lines[0] ?? 'NERV Agency', BRIEF_PUSH_TITLE_MAX),
      body: cut(lines.slice(1).join(' ') || 'NERV Agency · Brief', BRIEF_PUSH_BODY_MAX),
      icon: '/icons/icon-192.png',
      ...(receipt ? { tag: 'nerv-push-' + receipt } : {}),
      data: {
        id: delivery.id,
        ...(receipt ? { receipt } : {}),
        onActionClick: opens(receipt),
      },
    },
  };
}

/**
 * F-122-T04: an alert's push: the delivery line's label (`Grover · tent-a`, `FPVBuddy cleared after 2 h`) as the title
 * and the producer's message, whole (at most 300 characters), as the body; the same one-off receipt as a brief's.
 */
export function formatAlertPushPayload(delivery: { id: string; message: string }, receipt?: string) {
  const payload = formatBriefPushPayload(delivery, receipt);
  const split = delivery.message.indexOf(': ');
  if (split > 0) {
    payload.notification.title = cut(delivery.message.slice(0, split), BRIEF_PUSH_TITLE_MAX);
    payload.notification.body = cut(delivery.message.slice(split + 2), 300);
  }
  return payload;
}

/** The package's send with NERV's subject: config push.subject when given, else DEFAULT_VAPID_SUBJECT. */
export function sendWebPush(
  subscription: PushSubscriptionRecord,
  payload: string | object,
  vapid: { publicKey: string; privateKey: string; subject?: string },
  fetchFn: typeof fetch = fetch,
): Promise<PushResult> {
  return sendWithSubject(subscription, payload, { ...vapid, subject: vapid.subject ?? DEFAULT_VAPID_SUBJECT }, fetchFn);
}
