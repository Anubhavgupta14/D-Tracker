import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "@/server/admin";
import { DbError, deletePushToken, listPushTokens, updatePushToken, type PushTokenRow } from "@/server/db";
import { getReceipts, isGone, sendPush, type PushReceipt } from "@/server/push";
import { sameOrigin } from "@/server/session";

/**
 * Admin only. Is the app still installed on her phone?
 *
 * POST → sends a silent ping to each device and stores the push ticket.
 * GET  → reports each device; for pings older than ~15 min whose result is still
 *        unknown, it fetches the Expo receipt. A 'not_registered' receipt (or an
 *        immediate ticket error) means the app was uninstalled (or notifications
 *        were turned off) — that token is dropped.
 *
 * Honest limits (Expo's own): 'DeviceNotRegistered' can lag a real uninstall by a
 * while and isn't reliable right after one, and a phone that's merely off or
 * offline never reports it — the push just stays undelivered. So read 'gone' as
 * "probably uninstalled", never as proof she's unreachable.
 */

const RECEIPT_WAIT_MS = 15 * 60_000;

type DeviceStatus = {
  platform: string | null;
  status: PushTokenRow["status"];
  last_ping_at: string | null;
  awaiting_receipt: boolean;
};

const shape = (t: PushTokenRow): DeviceStatus => ({
  platform: t.platform,
  status: t.status,
  last_ping_at: t.last_ping_at,
  awaiting_receipt: Boolean(t.last_ticket) && t.status === "unknown",
});

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireAdmin(req, res)) return;

  try {
    if (req.method === "POST") {
      const tokens = await listPushTokens();
      if (!tokens.length) return res.status(409).json({ error: "No device is registered yet." });

      const now = new Date().toISOString();
      const tickets = await sendPush(
        tokens.map((t) => ({ to: t.token, data: { type: "ping" }, priority: "normal" as const })),
      );
      await Promise.all(
        tokens.map(async (t, i) => {
          const ticket = tickets[i];
          if (isGone(ticket)) {
            await deletePushToken(t.token).catch(() => {});
          } else if (ticket?.status === "ok") {
            await updatePushToken(t.token, {
              last_ticket: ticket.id ?? null,
              ticket_at: now,
              last_ping_at: now,
              status: "unknown",
            }).catch(() => {});
          }
        }),
      );
      return res.json({ ok: true, pinged: tokens.length, note: "Check back in ~15 minutes for the result." });
    }

    if (req.method !== "GET") return res.status(405).json({ error: "GET or POST" });

    // Resolve any receipts that are old enough to exist.
    const tokens = await listPushTokens();
    const due = tokens.filter(
      (t) => t.last_ticket && t.status === "unknown" && t.ticket_at && Date.now() - Date.parse(t.ticket_at) > RECEIPT_WAIT_MS,
    );
    if (due.length) {
      const receipts = await getReceipts(due.map((t) => t.last_ticket!)).catch(
        (): Record<string, PushReceipt> => ({}),
      );
      await Promise.all(
        due.map(async (t) => {
          const r = receipts[t.last_ticket!];
          if (!r) return; // receipt not ready yet
          if (isGone(r)) await deletePushToken(t.token).catch(() => {});
          else if (r.status === "ok") await updatePushToken(t.token, { status: "ok" }).catch(() => {});
        }),
      );
    }

    const fresh = due.length ? await listPushTokens() : tokens;
    return res.json({ devices: fresh.map(shape), checkedAt: new Date().toISOString() });
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
