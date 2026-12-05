import { getBusy, saveBusy } from "./db";

/**
 * Her "busy" status: a Jarvis status she sets (not the phone's Do Not Disturb), shown to
 * him on the admin page. It ends by itself at `until`, or stays on until she turns it off.
 */

export interface BusyStatus {
  busy: boolean;
  /** ISO time it ends; null while busy means "until I turn it off". */
  until: string | null;
  note: string | null;
  since: string | null;
}

const MAX_MINUTES = 24 * 60;

export async function busyStatus(): Promise<BusyStatus> {
  const row = await getBusy();
  const expired = row?.busy && row.busy_until !== null && Date.parse(row.busy_until) <= Date.now();
  if (!row || !row.busy || expired) return { busy: false, until: null, note: null, since: expired ? row!.busy_until : (row?.set_at ?? null) };
  return { busy: true, until: row.busy_until, note: row.note, since: row.set_at };
}

/** minutes: how long (1 min – 24 h); null = until she turns it off. */
export async function setBusy(minutes: number | null, note?: string | null): Promise<BusyStatus> {
  const m = minutes === null ? null : Math.round(Math.min(MAX_MINUTES, Math.max(1, minutes)));
  await saveBusy({
    busy: true,
    busy_until: m === null ? null : new Date(Date.now() + m * 60_000).toISOString(),
    note: note?.trim().slice(0, 80) || null,
  });
  return busyStatus();
}

export async function clearBusy(): Promise<BusyStatus> {
  await saveBusy({ busy: false, busy_until: null, note: null });
  return busyStatus();
}
