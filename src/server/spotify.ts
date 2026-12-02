import { PEOPLE } from "@/lib/config";
import { getSpotifyAccount, saveSpotifyAccount, updateSpotifyAccount, type SpotifyAccountRow } from "./db";

/**
 * His Spotify account, used on her behalf. Only his account is ever connected (from the
 * admin page); she never signs in to Spotify. Everything runs here because the client
 * secret and his tokens must never reach a phone.
 *
 * Spotify rules this follows (Development Mode, 2026):
 *  - Playlist songs live at /playlists/{id}/items, each song under `item` (was `track`).
 *  - New playlists are created with POST /me/playlists.
 *  - Search returns at most 10 results per request.
 *  - Refresh tokens last 6 months from when he authorised; then he reconnects.
 *  - The app owner (him) must have Premium; queueing on his player needs it anyway.
 */

const API = "https://api.spotify.com/v1";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const REFRESH_LIFETIME_MS = 182 * 24 * 60 * 60 * 1000;

export const SCOPES = [
  "playlist-read-private",
  "playlist-modify-private",
  "playlist-modify-public",
  "user-read-recently-played",
  "user-read-currently-playing",
  "user-read-playback-state",
  "user-modify-playback-state",
].join(" ");

/** One-time OAuth `state`, set by the admin-only connect route and checked by the callback. */
export const STATE_COOKIE = "dt_spotify_state";

export class SpotifyError extends Error {
  constructor(
    message: string,
    public status = 500,
    /** "not_connected" when he needs to (re)connect from the admin page. */
    public code?: string,
  ) {
    super(message);
  }
}

export function spotifyConfig() {
  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  return { id, secret, ready: Boolean(id && secret) };
}

/** Must match a Redirect URI saved in the Spotify app's dashboard exactly. */
export function redirectUri(host: string | undefined) {
  if (process.env.SPOTIFY_REDIRECT_URI) return process.env.SPOTIFY_REDIRECT_URI;
  const local = host?.startsWith("127.0.0.1") || host?.startsWith("localhost");
  return `${local ? "http" : "https"}://${host}/api/admin/spotify/callback`;
}

export function authorizeUrl(state: string, redirect: string) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: spotifyConfig().id ?? "",
    scope: SCOPES,
    redirect_uri: redirect,
    state,
    show_dialog: "true",
  });
  return `https://accounts.spotify.com/authorize?${q}`;
}

async function tokenRequest(body: Record<string, string>) {
  const { id, secret, ready } = spotifyConfig();
  if (!ready) throw new SpotifyError("Spotify isn't configured (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET).", 503);
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
    },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok) {
    if (json.error === "invalid_grant") {
      throw new SpotifyError(`Spotify needs ${PEOPLE.him} to reconnect.`, 401, "not_connected");
    }
    throw new SpotifyError(json.error_description ?? json.error ?? `Spotify token error (${res.status})`, 502);
  }
  return json;
}

const expiresAt = (seconds = 3600) => new Date(Date.now() + (seconds - 60) * 1000).toISOString();

/** Finish the OAuth flow: store his tokens, then make sure the three playlists exist. */
export async function connectWithCode(code: string, redirect: string) {
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirect });
  if (!t.access_token || !t.refresh_token) throw new SpotifyError("Spotify didn't return tokens.", 502);
  const me = await raw<{ display_name?: string; id?: string }>("/me", t.access_token);
  const previous = await getSpotifyAccount();
  await saveSpotifyAccount({
    refresh_token: t.refresh_token,
    access_token: t.access_token,
    access_expires_at: expiresAt(t.expires_in),
    authorized_at: new Date().toISOString(),
    display_name: me.display_name ?? me.id ?? null,
    // Keep the same playlists when he reconnects.
    for_her_playlist: previous?.for_her_playlist ?? null,
    us_playlist: previous?.us_playlist ?? null,
    from_her_playlist: previous?.from_her_playlist ?? null,
  });
  await ensurePlaylists();
}

async function account(): Promise<SpotifyAccountRow> {
  const row = await getSpotifyAccount();
  if (!row) throw new SpotifyError(`${PEOPLE.him} hasn't connected Spotify yet.`, 409, "not_connected");
  return row;
}

let refreshing: Promise<string> | null = null;

async function accessToken(force = false): Promise<string> {
  const row = await account();
  if (!force && row.access_token && row.access_expires_at && Date.parse(row.access_expires_at) > Date.now()) {
    return row.access_token;
  }
  refreshing ??= (async () => {
    try {
      const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: row.refresh_token });
      if (!t.access_token) throw new SpotifyError("Spotify didn't return an access token.", 502);
      // Spotify may send a new refresh token; keep the old one when it doesn't.
      await updateSpotifyAccount({
        access_token: t.access_token,
        access_expires_at: expiresAt(t.expires_in),
        ...(t.refresh_token ? { refresh_token: t.refresh_token } : {}),
      });
      return t.access_token;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

async function raw<T>(path: string, token: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 204 || res.status === 202) return undefined as T;
  const text = await res.text();
  let json: { error?: { message?: string; reason?: string; status?: number } } & Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const reason = json.error?.reason;
    if (res.status === 429) throw new SpotifyError("Spotify is busy, try again in a minute.", 429, reason);
    throw new SpotifyError(json.error?.message ?? `Spotify error ${res.status}`, res.status, reason);
  }
  return json as T;
}

/** A Web API call as him, refreshing the access token once if it was rejected. */
async function sp<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  try {
    return await raw<T>(path, await accessToken(), init);
  } catch (e) {
    if (e instanceof SpotifyError && e.status === 401 && e.code !== "not_connected") {
      return raw<T>(path, await accessToken(true), init);
    }
    throw e;
  }
}

/* ============================================================
   Status (admin page)
   ============================================================ */

export async function spotifyStatus() {
  const cfg = spotifyConfig();
  const row = cfg.ready ? await getSpotifyAccount() : null;
  return {
    configured: cfg.ready,
    connected: Boolean(row),
    displayName: row?.display_name ?? null,
    authorizedAt: row?.authorized_at ?? null,
    /** Spotify refresh tokens stop working 6 months after he authorised. */
    reconnectBy: row ? new Date(Date.parse(row.authorized_at) + REFRESH_LIFETIME_MS).toISOString() : null,
    /** Which playlists the app actually uses, and what it reads from them right now. */
    check: row ? await healthCheck(row) : null,
  };
}

/** For the admin page: the exact playlists in use and her current song of the day (or the error). */
async function healthCheck(row: SpotifyAccountRow) {
  const playlists = await Promise.all(
    (Object.keys(PLAYLISTS) as PlaylistKey[]).map(async (key) => {
      const id = row[key];
      if (!id) return { key, name: PLAYLISTS[key].name, url: null, songs: null, error: "Not created yet" };
      try {
        const [meta, head] = await Promise.all([
          sp<{ name?: string; external_urls?: { spotify?: string } }>(`/playlists/${id}?fields=name,external_urls`),
          sp<{ total?: number }>(`/playlists/${id}/items?limit=1`),
        ]);
        return { key, name: meta.name ?? PLAYLISTS[key].name, url: meta.external_urls?.spotify ?? null, songs: head.total ?? null, error: null };
      } catch (e) {
        return { key, name: PLAYLISTS[key].name, url: null, songs: null, error: (e as Error).message.slice(0, 160) };
      }
    }),
  );
  let songOfDay: string | null = null;
  let songOfDayError: string | null = null;
  try {
    const [first] = await songsForHer(1);
    songOfDay = first ? `${first.track.title} · ${first.track.artist} (added ${first.addedAt ?? "?"})` : null;
  } catch (e) {
    songOfDayError = (e as Error).message.slice(0, 200);
  }
  return { playlists, songOfDay, songOfDayError };
}

/* ============================================================
   Playlists
   ============================================================ */

type PlaylistKey = "for_her_playlist" | "us_playlist" | "from_her_playlist";

const PLAYLISTS: Record<PlaylistKey, { name: string; description: string }> = {
  for_her_playlist: {
    name: `For ${PEOPLE.her} 💗`,
    description: `Add a song here and it becomes ${PEOPLE.her}'s song of the day in Jarvis.`,
  },
  us_playlist: { name: `${PEOPLE.her} & ${PEOPLE.him} 💞`, description: `Songs ${PEOPLE.her} saved from Jarvis.` },
  from_her_playlist: { name: `From ${PEOPLE.her} 💌`, description: `Songs ${PEOPLE.her} dedicated to you from Jarvis.` },
};

interface SimplePlaylist {
  id: string;
  name: string;
  owner?: { id?: string };
  items?: { total?: number };
  /** Older field name for the song count. */
  tracks?: { total?: number };
}

/**
 * A playlist of his with this exact name already (e.g. made by hand, or by an earlier
 * attempt): reuse the one with the most songs instead of making yet another.
 */
async function findExisting(name: string): Promise<string | null> {
  const me = await sp<{ id: string }>("/me");
  let best: { id: string; songs: number } | null = null;
  for (let offset = 0; offset < 500; offset += 50) {
    const page = await sp<{ items: (SimplePlaylist | null)[]; next: string | null }>(`/me/playlists?limit=50&offset=${offset}`);
    for (const p of page.items ?? []) {
      if (!p || p.name !== name || p.owner?.id !== me.id) continue;
      const songs = p.items?.total ?? p.tracks?.total ?? 0;
      if (!best || songs > best.songs) best = { id: p.id, songs };
    }
    if (!page.next) break;
  }
  return best?.id ?? null;
}

let creating: Partial<Record<PlaylistKey, Promise<string>>> = {};

async function createPlaylist(key: PlaylistKey, reuse = true): Promise<string> {
  // One at a time per playlist, so parallel requests can't each make a copy.
  creating[key] ??= (async () => {
    try {
      const existing = reuse ? await findExisting(PLAYLISTS[key].name) : null;
      const id =
        existing ??
        (await sp<{ id: string }>("/me/playlists", { method: "POST", body: { ...PLAYLISTS[key], public: false } })).id;
      await updateSpotifyAccount({ [key]: id });
      return id;
    } finally {
      creating = { ...creating, [key]: undefined };
    }
  })();
  return creating[key]!;
}

export async function ensurePlaylists() {
  const row = await account();
  for (const key of Object.keys(PLAYLISTS) as PlaylistKey[]) if (!row[key]) await createPlaylist(key);
}

/** Run something against one of the playlists, recreating it if he deleted it. */
async function withPlaylist<T>(key: PlaylistKey, run: (id: string) => Promise<T>): Promise<T> {
  const row = await account();
  const id = row[key] ?? (await createPlaylist(key));
  try {
    return await run(id);
  } catch (e) {
    // He deleted it: make a fresh one (not a same-named one, which may be the deleted one's twin).
    if (e instanceof SpotifyError && e.status === 404) return run(await createPlaylist(key, false));
    throw e;
  }
}

/* ============================================================
   Tracks
   ============================================================ */

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  image: string | null;
  url: string;
  uri: string;
  durationMs: number;
}

interface SpTrack {
  id: string;
  name: string;
  uri: string;
  type?: string;
  duration_ms: number;
  artists?: { name: string }[];
  album?: { name?: string; images?: { url: string; width?: number | null }[] };
  external_urls?: { spotify?: string };
  is_local?: boolean;
}

function toTrack(t: SpTrack | null | undefined): Track | null {
  if (!t || !t.id || t.is_local || (t.type && t.type !== "track")) return null;
  // Images come largest first; ~300px is plenty for a phone card.
  const imgs = t.album?.images ?? [];
  const image = (imgs.find((i) => (i.width ?? 0) <= 320 && (i.width ?? 0) >= 200) ?? imgs[0])?.url ?? null;
  return {
    id: t.id,
    title: t.name,
    artist: (t.artists ?? []).map((a) => a.name).join(", "),
    album: t.album?.name ?? "",
    image,
    url: t.external_urls?.spotify ?? `https://open.spotify.com/track/${t.id}`,
    uri: t.uri,
    durationMs: t.duration_ms,
  };
}

const TRACK_ID = /^[A-Za-z0-9]{22}$/;
export const isTrackId = (id: unknown): id is string => typeof id === "string" && TRACK_ID.test(id);

export async function getTrack(id: string): Promise<Track> {
  if (!isTrackId(id)) throw new SpotifyError("Not a Spotify track id.", 400);
  const t = toTrack(await sp<SpTrack>(`/tracks/${id}`));
  if (!t) throw new SpotifyError("That song isn't available.", 404);
  return t;
}

export async function searchTracks(q: string): Promise<Track[]> {
  const query = q.trim().slice(0, 120);
  if (!query) return [];
  const r = await sp<{ tracks?: { items?: SpTrack[] } }>(
    `/search?${new URLSearchParams({ q: query, type: "track", limit: "10" })}`,
  );
  return (r.tracks?.items ?? []).map(toTrack).filter((t): t is Track => t !== null);
}

interface PlaylistItem {
  added_at: string | null;
  item?: SpTrack | null;
  /** Older field name; Spotify now sends `item`. */
  track?: SpTrack | null;
}

/** The newest `count` songs in one of the playlists, newest first. */
/** Hard cap on how many songs we read from one playlist (Spotify pages are 50 each). */
const MAX_PLAYLIST_SONGS = 500;

/** The newest `count` songs in one of the playlists (all of them by default), newest first. */
async function newestItems(key: PlaylistKey, count = MAX_PLAYLIST_SONGS): Promise<{ track: Track; addedAt: string | null }[]> {
  return withPlaylist(key, async (id) => {
    const head = await sp<{ total: number }>(`/playlists/${id}/items?limit=1`);
    if (!head.total) return [];
    const want = Math.min(count, MAX_PLAYLIST_SONGS, head.total);
    const offsets: number[] = [];
    for (let offset = head.total - want; offset < head.total; offset += 50) offsets.push(offset);
    const pages = await Promise.all(
      offsets.map((offset) =>
        sp<{ items: PlaylistItem[] }>(`/playlists/${id}/items?limit=${Math.min(50, head.total - offset)}&offset=${offset}`),
      ),
    );
    return pages
      .flatMap((p) => p.items ?? [])
      .map((i) => ({ track: toTrack(i.item ?? i.track), addedAt: i.added_at }))
      .filter((x): x is { track: Track; addedAt: string | null } => x.track !== null)
      .reverse();
  });
}

/** Name, Spotify link and song count of the playlist he dedicates songs in. */
export async function forHerPlaylistInfo(): Promise<{ name: string; url: string | null; total: number }> {
  return withPlaylist("for_her_playlist", async (id) => {
    const [meta, head] = await Promise.all([
      sp<{ name?: string; external_urls?: { spotify?: string } }>(`/playlists/${id}?fields=name,external_urls`),
      sp<{ total?: number }>(`/playlists/${id}/items?limit=1`),
    ]);
    return {
      name: meta.name ?? PLAYLISTS.for_her_playlist.name,
      url: meta.external_urls?.spotify ?? `https://open.spotify.com/playlist/${id}`,
      total: head.total ?? 0,
    };
  });
}

async function addToPlaylist(key: PlaylistKey, uri: string) {
  await withPlaylist(key, (id) => sp(`/playlists/${id}/items`, { method: "POST", body: { uris: [uri] } }));
}

/* ============================================================
   What the app shows
   ============================================================ */

/** His dedications to her, newest first; the first one is her song of the day. */
export const songsForHer = (count?: number) => newestItems("for_her_playlist", count);

/** Songs she saved to their shared playlist, newest first. */
export const ourSongs = (count?: number) => newestItems("us_playlist", count);

export const saveToOurs = async (id: string) => addToPlaylist("us_playlist", (await getTrack(id)).uri);

export async function addToFromHer(track: Track) {
  await addToPlaylist("from_her_playlist", track.uri);
}

/** What he's played in the last 24 hours: each song once, most recent first, with a play count. */
export async function hisRecentSongs(): Promise<{ track: Track; lastPlayedAt: string; plays: number }[]> {
  const r = await sp<{ items: { played_at: string; track: SpTrack }[] }>("/me/player/recently-played?limit=50");
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const byId = new Map<string, { track: Track; lastPlayedAt: string; plays: number }>();
  for (const it of r.items ?? []) {
    if (Date.parse(it.played_at) < since) continue;
    const t = toTrack(it.track);
    if (!t) continue;
    const prev = byId.get(t.id);
    if (prev) {
      prev.plays += 1;
      if (it.played_at > prev.lastPlayedAt) prev.lastPlayedAt = it.played_at;
    } else byId.set(t.id, { track: t, lastPlayedAt: it.played_at, plays: 1 });
  }
  return [...byId.values()].sort((a, b) => b.lastPlayedAt.localeCompare(a.lastPlayedAt));
}

export interface NowPlaying {
  track: Track;
  isPlaying: boolean;
  progressMs: number;
  /** Server time the progress was read, so the phone can keep the bar moving. */
  at: number;
}

export async function hisNowPlaying(): Promise<NowPlaying | null> {
  const r = await sp<{ is_playing?: boolean; progress_ms?: number; item?: SpTrack } | undefined>(
    "/me/player/currently-playing",
  );
  const track = toTrack(r?.item);
  if (!r || !track) return null;
  return { track, isPlaying: Boolean(r.is_playing), progressMs: r.progress_ms ?? 0, at: Date.now() };
}

/** Put a song next in his queue (needs his Spotify open on some device). */
export async function queueForHim(id: string): Promise<Track> {
  const track = await getTrack(id);
  try {
    await sp(`/me/player/queue?${new URLSearchParams({ uri: track.uri })}`, { method: "POST" });
  } catch (e) {
    if (e instanceof SpotifyError && (e.status === 404 || e.code === "NO_ACTIVE_DEVICE")) {
      throw new SpotifyError(`${PEOPLE.him}'s Spotify isn't open right now.`, 409, "no_active_device");
    }
    throw e;
  }
  return track;
}
