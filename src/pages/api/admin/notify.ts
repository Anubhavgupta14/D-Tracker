import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "@/server/admin";
import { DbError, deletePushToken, listPushTokens, updatePushToken } from "@/server/db";
import { isGone, sendPush } from "@/server/push";
import { sameOrigin } from "@/server/session";

/**
 * Admin only. Send her phone one notification you wrote yourself.
 *
 * POST { title, body, open } → { ok, sent, devices }
 *
 * Nothing here is automatic or scheduled: one press, one notification. It goes to the
 * app's "messages" channel (high importance, so it pops up), and tapping it opens the
 * screen picked in `open`. Needs an APK with push set up (Firebase); older installs
 * register no token and get nothing.
 */

const OPEN_TARGETS = {
  app: null,
  surprise: "/surprise",
  jarvis: "/jarvis",
  care: "/care",
} as const;
type OpenTarget = keyof typeof OPEN_TARGETS;

const LIMITS = { title: 65, body: 240 };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireAdmin(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "POST" });

  const { title, body, open } = (req.body ?? {}) as { title?: unknown; body?: unknown; open?: unknown };
  const t = typeof title === "string" ? title.trim() : "";
  const b = typeof body === "string" ? body.trim() : "";
  const target: OpenTarget = typeof open === "string" && open in OPEN_TARGETS ? (open as OpenTarget) : "app";
  if (!t || !b) return res.status(400).json({ error: "Write a title and a message." });
  if (t.length > LIMITS.title) return res.status(400).json({ error: `Keep the title under ${LIMITS.title} characters.` });
  if (b.length > LIMITS.body) return res.status(400).json({ error: `Keep the message under ${LIMITS.body} characters.` });

  try {
    const tokens = await listPushTokens();
    if (!tokens.length) {
      return res.status(409).json({
        error: "No device is registered yet. She needs the new APK (with push) and to open the app once while signed in.",
      });
    }

    const url = OPEN_TARGETS[target];
    const tickets = await sendPush(
      tokens.map((tk) => ({
        to: tk.token,
        title: t,
        body: b,
        data: { type: "admin-message", ...(url ? { url } : {}) },
        priority: "high" as const,
        channelId: "messages",
        sound: "default" as const,
      })),
    );

    let sent = 0;
    const problems: string[] = [];
    await Promise.all(
      tokens.map(async (tk, i) => {
        const ticket = tickets[i];
        if (isGone(ticket)) {
          await deletePushToken(tk.token).catch(() => {});
        } else if (ticket?.status === "ok") {
          sent += 1;
          await updatePushToken(tk.token, { last_ticket: ticket.id ?? null, ticket_at: new Date().toISOString() }).catch(
            () => {},
          );
        } else if (ticket?.message) {
          problems.push(ticket.message);
        }
      }),
    );

    return res.json({ ok: true, sent, devices: tokens.length, problems });
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
