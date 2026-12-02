import type { NextApiRequest, NextApiResponse } from "next";
import { requireAdmin } from "@/server/admin";
import { DbError, deleteSpotifyAccount } from "@/server/db";
import { sameOrigin } from "@/server/session";
import { spotifyStatus } from "@/server/spotify";

/**
 * Admin only. GET → is his Spotify connected (and until when). DELETE → disconnect
 * (forgets his tokens; the playlists stay in his Spotify and are re-created if missing).
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireAdmin(req, res)) return;
  try {
    if (req.method === "GET") return res.json(await spotifyStatus());
    if (req.method === "DELETE") {
      await deleteSpotifyAccount();
      return res.json({ ok: true });
    }
    return res.status(405).json({ error: "GET or DELETE" });
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
