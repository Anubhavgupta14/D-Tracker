import { PEOPLE } from "@/lib/config";
import { type Feeling, findWisdom } from "./gita";
import { mailConfig, mailError, sendMail } from "./mail";
import { clearBusy, setBusy } from "../busy";
import { dedicateToHim, getHisRecent, getNowPlaying, getSongsForHer } from "../music";
import { isTrackId, queueForHim, saveToOurs, searchTracks, SpotifyError, type Track } from "../spotify";

/* Server-side tools. Each returns a plain object that goes back to Gemini. */

type Result = Record<string, unknown>;

/* ---------- Bhagavad Gita wisdom (console her when she's low/anxious/overthinking) ---------- */

const FEELINGS: Feeling[] = [
  "overthinking",
  "anxiety",
  "sadness",
  "grief",
  "fear",
  "anger",
  "guilt",
  "loneliness",
  "stress",
  "hopelessness",
  "attachment",
  "peace",
  "purpose",
  "general",
];

export function gitaWisdom(args: Record<string, unknown>): Result {
  const raw = String(args.feeling ?? "general") as Feeling;
  const feeling = FEELINGS.includes(raw) ? raw : "general";
  const about = String(args.about ?? "").slice(0, 400);
  const verses = findWisdom(feeling, about, 3);
  return {
    verses,
    guidance:
      "Comfort her first in your own warm, gentle words — acknowledge what she feels. Then weave in ONE of these verses naturally: say the chapter and verse, give its meaning plainly (not word-for-word Sanskrit when spoken aloud), and relate it to her situation as a lived example. Never preach. Keep it to a few spoken sentences. If she seems in real crisis or hopeless about living, gently encourage her to reach a person she trusts or a helpline, and (in the app) that Help mode and calling Anubhav are right there.",
  };
}

/* ---------- Tavily web search ---------- */

export async function webSearch(args: Record<string, unknown>): Promise<Result> {
  const key = process.env.TAVILY_API_KEY;
  if (!key)
    return {
      error:
        "Live web search is unavailable right now. Do NOT give up: carry on with your own knowledge of well-known, long-running places and finish the task (e.g. still call show_date_plan). Briefly mention prices and hours aren't live-checked.",
    };
  const query = String(args.query ?? "").slice(0, 400);
  if (!query) return { error: "Empty query" };
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        query,
        topic: args.topic === "news" ? "news" : "general",
        search_depth: "basic",
        max_results: 6,
        include_answer: true,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json();
    if (!res.ok) return { error: `Search failed: ${json.detail?.error ?? json.error ?? res.status}` };
    return {
      answer: json.answer,
      results: (json.results ?? []).map((r: { title: string; url: string; content: string }) => ({
        title: r.title,
        url: r.url,
        snippet: String(r.content ?? "").slice(0, 500),
      })),
    };
  } catch (e) {
    return { error: `Search failed: ${(e as Error).message}` };
  }
}

/* ---------- Reverse geocoding (OpenStreetMap) for get_location answers ---------- */

export async function reverseGeocode(lat: number, lng: number): Promise<string | undefined> {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&lat=${lat}&lon=${lng}`,
      { headers: { "user-agent": "d-tracker-jarvis/1.0", "accept-language": "en" }, signal: AbortSignal.timeout(6000) },
    );
    if (!res.ok) return undefined;
    const json = await res.json();
    return json.display_name as string | undefined;
  } catch {
    return undefined;
  }
}

/* ---------- Email to Anubhav (Gmail SMTP) ---------- */

const CATEGORY: Record<string, { emoji: string; label: string }> = {
  chocolate: { emoji: "🍫", label: "Chocolate request" },
  food: { emoji: "🍜", label: "Food request" },
  flowers: { emoji: "💐", label: "Flower request" },
  hug: { emoji: "🫂", label: "Hug request" },
  miss_you: { emoji: "💗", label: "She misses you" },
  date_request: { emoji: "🗓️", label: "Date request" },
  sos: { emoji: "🚨", label: "SOS" },
  message: { emoji: "💌", label: "Message" },
};

// A deployed endpoint is public, so cap how many emails it can send.
const sent: number[] = [];
const MAX_PER_HOUR = 10;

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function sendToEngineer(args: Record<string, unknown>): Promise<Result> {
  if (!mailConfig().ready) {
    return { error: "Email isn't configured yet (GMAIL_USER / GMAIL_APP_PASSWORD missing). Suggest calling him instead." };
  }
  const now = Date.now();
  while (sent.length && now - sent[0] > 3_600_000) sent.shift();
  if (sent.length >= MAX_PER_HOUR) return { error: "Too many messages this hour. Suggest a call instead." };

  const cat = CATEGORY[String(args.category)] ?? CATEGORY.message;
  const items = Array.isArray(args.items) ? args.items.map(String).slice(0, 20) : [];
  const loc = (args.location ?? null) as { lat?: number; lng?: number; address?: string } | null;
  const hasCoords = typeof loc?.lat === "number" && typeof loc?.lng === "number";
  const mapsUrl = hasCoords ? `https://www.google.com/maps?q=${loc!.lat},${loc!.lng}` : undefined;
  const urgency = String(args.urgency ?? "");
  const subject = `${cat.emoji} ${String(args.subject ?? cat.label).slice(0, 120)}`;

  const html = `
  <div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:auto;background:#fff5ef;border-radius:24px;padding:28px;color:#2e1a2b">
    <p style="margin:0;font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#806878">J.A.R.V.I.S. · on behalf of ${esc(PEOPLE.her)}</p>
    <h1 style="margin:8px 0 4px;font-size:26px">${cat.emoji} ${esc(cat.label)}</h1>
    ${urgency ? `<p style="margin:0 0 12px;font-weight:700;color:#e5487a">Urgency: ${esc(urgency.toUpperCase())}</p>` : ""}
    <div style="background:#fff;border-radius:18px;padding:18px;font-size:16px;line-height:1.5">${esc(args.message)}</div>
    ${items.length ? `<h3 style="margin:20px 0 6px">Requested items</h3><ul style="margin:0;padding-left:20px">${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
    ${
      loc && (hasCoords || loc.address)
        ? `<h3 style="margin:20px 0 6px">Delivery location</h3><p style="margin:0">${esc(loc.address ?? "")}</p>${
            mapsUrl ? `<p style="margin:10px 0 0"><a href="${mapsUrl}" style="display:inline-block;background:#e5487a;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:700">Open in Google Maps</a></p>` : ""
          }`
        : ""
    }
    <p style="margin:24px 0 0;font-size:13px;color:#806878">Sent ${esc(new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }))} IST. Respond promptly, sir. She's counting on you.</p>
  </div>`;

  // Plain-text twin: better deliverability, and readable in notification previews.
  const text = [
    `${cat.emoji} ${cat.label} from ${PEOPLE.her} (via Jarvis)`,
    urgency ? `Urgency: ${urgency.toUpperCase()}` : "",
    "",
    String(args.message ?? ""),
    items.length ? `\nRequested: ${items.join(", ")}` : "",
    loc?.address ? `\nLocation: ${loc.address}` : "",
    mapsUrl ? `Map: ${mapsUrl}` : "",
  ]
    .filter((l) => l !== "")
    .join("\n");

  try {
    await sendMail({ subject, html, text });
    sent.push(now);
    return { ok: true, sent_to: PEOPLE.him, subject, included_location: Boolean(loc) };
  } catch (e) {
    return { error: `Email failed: ${mailError(e)}` };
  }
}

/* ---------- Spotify (his account, used on her behalf) ---------- */

const slim = (t: Track) => ({ track_id: t.id, title: t.title, artist: t.artist });

export async function spotifyMusic(args: Record<string, unknown>): Promise<Result> {
  const action = String(args.action ?? "");
  const trackId = String(args.track_id ?? "");
  try {
    switch (action) {
      case "his_recent": {
        const [recent, now, forHer] = await Promise.all([getHisRecent(), getNowPlaying(), getSongsForHer()]);
        return {
          playing_now: now?.isPlaying ? slim(now.track) : null,
          last_24_hours: recent.slice(0, 15).map((r) => ({ ...slim(r.track), plays: r.plays, last_played: r.lastPlayedAt })),
          his_dedications_to_her: forHer.slice(0, 5).map((d) => ({ ...slim(d.track), added: d.addedAt })),
        };
      }
      case "search": {
        const tracks = await searchTracks(String(args.query ?? ""));
        return tracks.length ? { tracks: tracks.map(slim) } : { error: "Nothing found on Spotify for that." };
      }
      case "save":
        if (!isTrackId(trackId)) return { error: "Search first to get a track_id." };
        await saveToOurs(trackId);
        return { ok: true, saved_to: `${PEOPLE.her} & ${PEOPLE.him} 💞` };
      case "dedicate": {
        if (!isTrackId(trackId)) return { error: "Search first to get a track_id." };
        const r = await dedicateToHim(trackId, typeof args.note === "string" ? args.note : undefined);
        return { ok: true, dedicated: slim(r.track), emailed_him: r.emailed };
      }
      case "queue": {
        if (!isTrackId(trackId)) return { error: "Search first to get a track_id." };
        const t = await queueForHim(trackId);
        return { ok: true, queued: slim(t), note: `It plays next on ${PEOPLE.him}'s Spotify.` };
      }
      default:
        return { error: `Unknown action ${action}` };
    }
  } catch (e) {
    if (e instanceof SpotifyError && e.code === "not_connected") {
      return { error: `${PEOPLE.him} hasn't connected Spotify yet, so music features aren't available. Offer song ideas in words instead.` };
    }
    return { error: (e as Error).message };
  }
}

/**
 * recommend_songs cards: look each song up on Spotify so the card gets the exact track
 * (album art, a direct link) instead of a search link. Best effort, a few seconds at most;
 * anything not found keeps the title/artist search links.
 */
export async function withSpotifyTracks(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const songs = Array.isArray(args.songs) ? (args.songs as Record<string, unknown>[]) : [];
  if (!songs.length) return args;
  const lookup = Promise.all(
    songs.map(async (s) => {
      try {
        const [t] = await searchTracks(`${String(s.title ?? "")} ${String(s.artist ?? "")}`);
        return t ? { ...s, trackId: t.id, url: t.url, image: t.image } : s;
      } catch {
        return s;
      }
    }),
  );
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 4000));
  const found = await Promise.race([lookup, timeout]);
  return found ? { ...args, songs: found } : args;
}

/* ---------- Her busy status (shown to Anubhav) ---------- */

export async function setBusyTool(args: Record<string, unknown>): Promise<Result> {
  try {
    if (args.busy === false) {
      await clearBusy();
      return { ok: true, status: `Available. ${PEOPLE.him} sees she's free.` };
    }
    const minutes = typeof args.minutes === "number" && args.minutes > 0 ? args.minutes : null;
    const s = await setBusy(minutes, typeof args.note === "string" ? args.note : null);
    const until = s.until ? new Date(s.until).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : null;
    return { ok: true, status: `Busy${until ? ` until ${until}` : " until she turns it off"}. ${PEOPLE.him} can see it.` };
  } catch (e) {
    return { error: `Couldn't set the status: ${(e as Error).message}` };
  }
}
