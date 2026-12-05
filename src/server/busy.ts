import { PEOPLE } from "@/lib/config";
import { getBusy, saveBusy } from "./db";
import { mailConfig, mailError, sendMail } from "./jarvis/mail";

/**
 * Her "busy" status: a Jarvis status she sets (not the phone's Do Not Disturb), shown to
 * him on the admin page and emailed to him when she turns it on or off. It ends by itself
 * at `until`, or stays on until she turns it off.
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

/** minutes: how long (1 min – 24 h); null = until she turns it off. Emails him. */
export async function setBusy(minutes: number | null, note?: string | null): Promise<BusyStatus> {
  const m = minutes === null ? null : Math.round(Math.min(MAX_MINUTES, Math.max(1, minutes)));
  await saveBusy({
    busy: true,
    busy_until: m === null ? null : new Date(Date.now() + m * 60_000).toISOString(),
    note: note?.trim().slice(0, 80) || null,
  });
  const status = await busyStatus();
  await tellHim(status);
  return status;
}

/** She's free again. Emails him only if she was actually busy (not on a repeated tap). */
export async function clearBusy(): Promise<BusyStatus> {
  const was = await busyStatus();
  await saveBusy({ busy: false, busy_until: null, note: null });
  const status = await busyStatus();
  if (was.busy) await tellHim(status);
  return status;
}

/* ============================================================
   Email to him (Gmail SMTP, same as Jarvis's other emails)
   ============================================================ */

// A public endpoint: cap how many of these it can send.
const sentAt: number[] = [];
const MAX_PER_HOUR = 20;

const ist = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Best effort: a mail problem never stops her status from changing. */
async function tellHim(s: BusyStatus) {
  if (!mailConfig().ready) {
    console.warn("[busy] not emailed: GMAIL_USER / GMAIL_APP_PASSWORD aren't set on the server");
    return;
  }
  const now = Date.now();
  while (sentAt.length && now - sentAt[0] > 3_600_000) sentAt.shift();
  if (sentAt.length >= MAX_PER_HOUR) {
    console.warn("[busy] not emailed: hourly limit reached");
    return;
  }

  const her = PEOPLE.her;
  const subject = s.busy
    ? `🔴 ${her} is busy${s.note ? ` · ${s.note}` : ""}${s.until ? ` · until ${ist(s.until)}` : ""}`
    : `🟢 ${her} is available now`;
  const detail = s.busy
    ? s.until
      ? `Until ${ist(s.until)} IST (it switches off by itself then).`
      : "Until she turns it off."
    : "She's free to talk.";
  const html = `
  <div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:auto;background:#fff5ef;border-radius:24px;padding:28px;color:#2e1a2b">
    <p style="margin:0;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#806878">J.A.R.V.I.S. · ${esc(her)}'s status</p>
    <h1 style="margin:10px 0 6px;font-size:24px">${s.busy ? "🔴" : "🟢"} ${esc(s.busy ? `${her} is busy` : `${her} is available now`)}</h1>
    ${s.busy && s.note ? `<p style="margin:0 0 6px;font-size:17px;font-weight:600">${esc(s.note)}</p>` : ""}
    <p style="margin:0;font-size:15px;color:#806878">${esc(detail)}</p>
    <p style="margin:20px 0 0;font-size:12px;color:#806878">Sent ${esc(ist(new Date().toISOString()))} IST.</p>
  </div>`;
  const text = [subject, s.busy && s.note ? s.note : "", detail].filter(Boolean).join("\n");

  try {
    await sendMail({ subject, html, text });
    sentAt.push(now);
  } catch (e) {
    // The status changed anyway; the admin page still shows it. Visible in Vercel's logs.
    console.error(`[busy] email failed: ${mailError(e)}`);
  }
}
