import { randomUUID } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "@/server/admin";
import { createLocationRequest, DbError, deletePushToken, listPushTokens, updatePushToken } from "@/server/db";
import { isGone, sendPush } from "@/server/push";
import { sameOrigin } from "@/server/session";

/**
 * Admin only. Ask her phone for its current location.
 *
 * POST → { ok, requestId, sent, devices }
 *
 * This creates a pending request and sends a high-priority DATA push to every
 * registered device. The phone responds by starting the normal foreground-service
 * share, which puts a visible "requested your location" notification on her
 * screen. If no push wakes the phone, it picks the request up next time the app
 * is opened (it polls GET /api/location?pending=1). There is deliberately no way
 * here to read her location without that on-screen notice.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireAdmin(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "POST" });

  try {
    const tokens = await listPushTokens();
    if (!tokens.length) {
      return res.status(409).json({ error: "No device is registered yet. Open the app on her phone once while signed in." });
    }

    const requestId = randomUUID();
    await createLocationRequest(requestId);

    const tickets = await sendPush(
      tokens.map((t) => ({
        to: t.token,
        data: { type: "locate", requestId },
        priority: "high" as const,
      })),
    );

    // A ticket can already report an uninstalled device — clean those up.
    let sent = 0;
    await Promise.all(
      tokens.map(async (t, i) => {
        const ticket = tickets[i];
        if (isGone(ticket)) {
          await deletePushToken(t.token).catch(() => {});
        } else if (ticket?.status === "ok") {
          sent += 1;
          await updatePushToken(t.token, { last_ticket: ticket.id ?? null, ticket_at: new Date().toISOString() }).catch(
            () => {},
          );
        }
      }),
    );

    return res.json({ ok: true, requestId, sent, devices: tokens.length });
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
