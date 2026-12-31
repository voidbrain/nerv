/**
 * F-256-T75: no date moves in silence. A date the owner was told is kept; when the date of the same thing is now
 * another, he is told again once, with the reason, and the new date becomes the one he was told. A date he was never
 * told is not his to hear about. Plain code, no model.
 */
export interface ToldDate {
  subject: string;
  date: string;
}
export interface DateNow extends ToldDate {
  /** Why it is that date now. */
  reason: string;
}
export interface DateMoved {
  subject: string;
  from: string;
  to: string;
  message: string;
}

/** The messages for the dates that moved since he was told, and the dates he was told after them. */
export function movedDates(
  told: readonly ToldDate[],
  now: readonly DateNow[],
): { messages: DateMoved[]; told: ToldDate[] } {
  const current = new Map(now.map((n) => [n.subject, n]));
  const messages: DateMoved[] = [];
  const after = told.map((t) => {
    const n = current.get(t.subject);
    if (!n || n.date === t.date) return t;
    const reason = n.reason.trim() || 'no reason was recorded';
    messages.push({
      subject: t.subject,
      from: t.date,
      to: n.date,
      message: `${t.subject}: the date moved from ${t.date} to ${n.date}. Why: ${reason}.`,
    });
    return { subject: t.subject, date: n.date };
  });
  return { messages, told: after };
}
