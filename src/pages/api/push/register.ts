import type { NextApiRequest, NextApiResponse } from "next";
import { DbError, savePushToken } from "@/server/db";
import { requireSession, sameOrigin } from "@/server/session";

/**
 * Her phone (Jarvis) registers its Expo push token here on every launch.
 *
 * POST { token, platform } → { ok: true }
 *
 * The token lets the server (a) health-check the install via push receipts and
 * (b) deliver a location request. A request always makes her phone start a
 * VISIBLE share — the token is never used to read her location silently.
 */
export const config = { api: { bodyParser: { sizeLimit: "8kb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireSession(req, res)) return;
  if (req.method !== "POST") return res.status(405).json({ error: "POST" });

  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  const platform = typeof req.body?.platform === "string" ? req.body.platform.slice(0, 16) : null;

  // Expo tokens look like ExponentPushToken[...] or ExpoPushToken[...].
  if (!/^Ex(?:ponent|po)PushToken\[.+\]$/.test(token)) {
    return res.status(400).json({ error: "Not an Expo push token" });
  }

  try {
    await savePushToken(token, platform);
    return res.json({ ok: true });
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
