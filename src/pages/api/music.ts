import type { NextApiRequest, NextApiResponse } from "next";
import { DbError } from "@/server/db";
import { dedicateToHim, forget, getNowPlaying, getOurSongs, herDedications, musicToday } from "@/server/music";
import { requireSession, sameOrigin } from "@/server/session";
import { isTrackId, queueForHim, saveToOurs, searchTracks, SpotifyError } from "@/server/spotify";

/**
 * Her music, through his Spotify account (she never signs in to Spotify).
 *
 * GET ?view=today          → { forHer, recent, now }   his dedications, his last 24h, now playing
 * GET ?view=now            → { now }                   for the live "Us Space" view
 * GET ?view=search&q=...   → { tracks }                up to 10 (Spotify's limit)
 * GET ?view=ours           → { ours, fromHer }         their saved songs + her dedications to him
 * POST { action: "save", trackId }               → add to their shared playlist
 * POST { action: "dedicate", trackId, note? }    → his "From her" playlist + email to him
 * POST { action: "queue", trackId }              → play it next on his Spotify (if it's open)
 *
 * Errors carry `code: "not_connected"` when he needs to connect Spotify on the admin page.
 */
export const config = { api: { bodyParser: { sizeLimit: "8kb" } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireSession(req, res)) return;

  try {
    if (req.method === "GET") {
      const view = String(req.query.view ?? "today");
      if (view === "today") return res.json(await musicToday());
      if (view === "now") return res.json({ now: await getNowPlaying() });
      if (view === "search") return res.json({ tracks: await searchTracks(String(req.query.q ?? "")) });
      if (view === "ours") {
        const [ours, fromHer] = await Promise.all([getOurSongs(), herDedications(20)]);
        return res.json({ ours, fromHer });
      }
      return res.status(400).json({ error: "Unknown view" });
    }

    if (req.method === "POST") {
      const { action, trackId, note } = (req.body ?? {}) as { action?: unknown; trackId?: unknown; note?: unknown };
      if (!isTrackId(trackId)) return res.status(400).json({ error: "Pick a song first." });
      if (action === "save") {
        await saveToOurs(trackId);
        forget("ours");
        return res.json({ ok: true });
      }
      if (action === "dedicate") {
        const r = await dedicateToHim(trackId, typeof note === "string" ? note : undefined);
        return res.json({ ok: true, emailed: r.emailed });
      }
      if (action === "queue") {
        const track = await queueForHim(trackId);
        forget("now");
        return res.json({ ok: true, track });
      }
      return res.status(400).json({ error: "Unknown action" });
    }

    return res.status(405).json({ error: "GET or POST" });
  } catch (e) {
    if (e instanceof SpotifyError) return res.status(e.status).json({ error: e.message, code: e.code });
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
