import type { NextApiRequest, NextApiResponse } from "next";
import { busyStatus, clearBusy, setBusy } from "@/server/busy";
import { DbError } from "@/server/db";
import { requireSession, sameOrigin } from "@/server/session";

/**
 * Her busy status (a Jarvis status, not the phone's DND).
 *
 * GET                                       → { busy, until, note, since }
 * POST { busy: true, minutes?, note? }      → busy for that long (no minutes = until she turns it off)
 * POST { busy: false }                      → available again
 */
export const config = { api: { bodyParser: { sizeLimit: "4kb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireSession(req, res)) return;
  try {
    if (req.method === "GET") return res.json(await busyStatus());
    if (req.method !== "POST") return res.status(405).json({ error: "GET or POST" });
    const { busy, minutes, note } = (req.body ?? {}) as { busy?: unknown; minutes?: unknown; note?: unknown };
    if (busy === false) return res.json(await clearBusy());
    if (busy !== true) return res.status(400).json({ error: "Say busy: true or false" });
    const m = typeof minutes === "number" && Number.isFinite(minutes) ? minutes : null;
    return res.json(await setBusy(m, typeof note === "string" ? note : null));
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
