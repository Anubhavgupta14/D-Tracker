import { PEOPLE } from "@/lib/config";
import { addSongDedication, listSongDedications } from "./db";
import { mailConfig, mailError, sendMail } from "./jarvis/mail";
import {
  addToFromHer,
  forHerPlaylistInfo,
  getTrack,
  hisNowPlaying,
  hisRecentSongs,
  ourSongs,
  songsForHer,
  SpotifyError,
  type Track,
} from "./spotify";

/**
 * The music features both the app (/api/music) and Jarvis use, on top of his Spotify
 * account (server/spotify.ts).
 */

/* A few seconds of caching per server instance keeps Spotify calls (and quota) down. */
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}
export const forget = (key: string) => cache.delete(key);

export const getSongsForHer = () => cached("forHer", 30_000, () => songsForHer());
export const getForHerPlaylist = () => cached("forHerInfo", 60_000, forHerPlaylistInfo);
export const getHisRecent = () => cached("recent", 60_000, hisRecentSongs);
export const getNowPlaying = () => cached("now", 4_000, hisNowPlaying);
export const getOurSongs = () => cached("ours", 30_000, () => ourSongs());

/** Everything the "Us" tab opens with. Each part fails on its own, so one hiccup doesn't blank the screen. */
export async function musicToday() {
  // What went wrong, per part, so the app can say so instead of looking empty.
  const problems: Record<string, string> = {};
  const soft = async <T>(part: string, p: Promise<T>): Promise<T | null> => {
    try {
      return await p;
    } catch (e) {
      if (e instanceof SpotifyError && e.code === "not_connected") throw e;
      problems[part] = (e as Error).message.slice(0, 200);
      return null;
    }
  };
  const [forHer, forHerPlaylist, recent, now] = await Promise.all([
    soft("forHer", getSongsForHer()),
    soft("forHerPlaylist", getForHerPlaylist()),
    soft("recent", getHisRecent()),
    soft("now", getNowPlaying()),
  ]);
  return { forHer: forHer ?? [], forHerPlaylist, recent: recent ?? [], now, problems };
}

/* ============================================================
   She dedicates a song to him → his playlist + an email
   ============================================================ */

const sentAt: number[] = [];
const MAX_PER_HOUR = 15;

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function dedicateToHim(trackId: string, note?: string) {
  const now = Date.now();
  while (sentAt.length && now - sentAt[0] > 3_600_000) sentAt.shift();
  if (sentAt.length >= MAX_PER_HOUR) throw new SpotifyError("That's a lot of dedications for one hour. Try again a bit later.", 429);

  const track = await getTrack(trackId);
  const cleanNote = note?.trim().slice(0, 300) || null;
  await addToFromHer(track);
  await addSongDedication({
    track_id: track.id,
    title: track.title,
    artist: track.artist,
    image: track.image,
    note: cleanNote,
  });
  sentAt.push(now);

  let emailed = false;
  let emailError: string | undefined;
  if (mailConfig().ready) {
    try {
      await sendMail(dedicationEmail(track, cleanNote));
      emailed = true;
    } catch (e) {
      emailError = mailError(e);
    }
  }
  return { track, emailed, emailError };
}

function dedicationEmail(track: Track, note: string | null) {
  const subject = `🎵 ${PEOPLE.her} dedicated a song to you: ${track.title}`;
  const html = `
  <div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:auto;background:#fff5ef;border-radius:24px;padding:28px;color:#2e1a2b">
    <p style="margin:0;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#806878">A song for you · from ${esc(PEOPLE.her)}</p>
    <div style="margin:16px 0;background:#fff;border-radius:18px;padding:16px;display:flex;gap:14px;align-items:center">
      ${track.image ? `<img src="${esc(track.image)}" width="88" height="88" alt="" style="border-radius:12px;display:block">` : ""}
      <div>
        <p style="margin:0;font-size:20px;font-weight:700">${esc(track.title)}</p>
        <p style="margin:4px 0 0;color:#806878">${esc(track.artist)}</p>
      </div>
    </div>
    ${note ? `<div style="background:#fff;border-radius:18px;padding:16px;font-size:16px;line-height:1.5">“${esc(note)}”</div>` : ""}
    <p style="margin:20px 0 0"><a href="${esc(track.url)}" style="display:inline-block;background:#1db954;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:700">Play on Spotify</a></p>
    <p style="margin:16px 0 0;font-size:13px;color:#806878">It's also in your "From ${esc(PEOPLE.her)} 💌" playlist. Sent ${esc(
      new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
    )} IST.</p>
  </div>`;
  const text = [
    `${PEOPLE.her} dedicated a song to you 🎵`,
    `${track.title} · ${track.artist}`,
    note ? `\n“${note}”` : "",
    `\n${track.url}`,
  ]
    .filter(Boolean)
    .join("\n");
  return { subject, html, text };
}

export const herDedications = (limit = 20) => listSongDedications(limit);

/** For Jarvis's prompt: a short, readable summary of their music right now. */
export async function musicContextLine(): Promise<string | null> {
  try {
    const [forHer, recent] = await Promise.all([getSongsForHer(), getHisRecent()]);
    const parts: string[] = [];
    const sotd = forHer[0];
    if (sotd) {
      parts.push(
        `${PEOPLE.him}'s latest song dedication to her: "${sotd.track.title}" by ${sotd.track.artist}${sotd.addedAt ? ` (added ${sotd.addedAt.slice(0, 10)})` : ""}.`,
      );
    }
    if (recent.length) {
      parts.push(
        `${PEOPLE.him} has listened to these in the last 24 hours: ${recent
          .slice(0, 8)
          .map((r) => `"${r.track.title}" by ${r.track.artist}`)
          .join("; ")}.`,
      );
    }
    return parts.length ? parts.join(" ") : null;
  } catch {
    return null;
  }
}
