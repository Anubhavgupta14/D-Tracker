import type { Content } from "@/lib/jarvis/protocol";

/**
 * Server-only Supabase access through its REST API (PostgREST) with the secret
 * key. The secret key bypasses Row Level Security, so it must never reach the
 * browser: this file is only imported by API routes.
 */

export class DbError extends Error {
  constructor(
    message: string,
    public status = 500,
  ) {
    super(message);
  }
}

function cfg() {
  const url = (process.env.SUPABASE_URL || process.env.PROJECT_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url) throw new DbError("Supabase URL missing: set PROJECT_URL (or SUPABASE_URL) in .env");
  if (!key) throw new DbError("Supabase secret key missing: set SUPABASE_SECRET_KEY in .env");
  return { url, key };
}

async function rest<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; prefer?: string } = {},
): Promise<T> {
  const { url, key } = cfg();
  const res = await fetch(`${url}/rest/v1/${path}`, {
    method: init.method ?? "GET",
    headers: {
      apikey: key,
      "content-type": "application/json",
      ...(init.prefer ? { prefer: init.prefer } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j.message ?? j.hint ?? text;
      // Table missing → the schema hasn't been run yet.
      if (j.code === "PGRST205" || j.code === "42P01") msg = "Database tables not found. Run supabase/schema.sql in the Supabase SQL editor.";
    } catch {
      /* not JSON */
    }
    throw new DbError(msg.slice(0, 300), res.status);
  }
  if (res.status === 204 || (init.method && init.method !== "GET")) return undefined as T;
  return (await res.json()) as T;
}

const UPSERT = "resolution=merge-duplicates,return=minimal";

/* ---------- Rows ---------- */

export interface PeriodRow {
  start: string;
  end: string | null;
}
export interface DayLogRow {
  day: string;
  pain: number | null;
  moods: string[];
}
export interface SettingsRow {
  cycle_length: number;
  period_length: number;
  treats_opened: number;
  best_crush_score: number;
  jarvis_introduced: boolean;
}
export interface MessageRow {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
}

/* ---------- Reads ---------- */

export async function loadAll() {
  const [periods, logs, settings, messages] = await Promise.all([
    rest<PeriodRow[]>("periods?select=start,end&order=start.asc"),
    rest<DayLogRow[]>("day_logs?select=day,pain,moods&order=day.asc"),
    rest<SettingsRow[]>("app_settings?select=cycle_length,period_length,treats_opened,best_crush_score,jarvis_introduced&id=eq.1"),
    rest<MessageRow[]>("jarvis_messages?select=id,kind,payload&order=seq.desc&limit=120"),
  ]);
  return { periods, logs, settings: settings[0] ?? null, messages: messages.reverse() };
}

export async function getSettings(): Promise<SettingsRow | null> {
  const rows = await rest<SettingsRow[]>("app_settings?select=*&id=eq.1");
  return rows[0] ?? null;
}

export async function getHistory(): Promise<Content[]> {
  const rows = await rest<{ contents: Content[] }[]>("jarvis_history?select=contents&id=eq.1");
  return Array.isArray(rows[0]?.contents) ? rows[0].contents : [];
}

/* ---------- Writes ---------- */

export const upsertPeriods = (rows: PeriodRow[]) =>
  rows.length ? rest("periods", { method: "POST", body: rows, prefer: UPSERT }) : Promise.resolve();

export const deletePeriods = (starts: string[]) =>
  starts.length ? rest(`periods?start=in.(${starts.join(",")})`, { method: "DELETE" }) : Promise.resolve();

export const upsertDayLogs = (rows: DayLogRow[]) =>
  rows.length ? rest("day_logs", { method: "POST", body: rows, prefer: UPSERT }) : Promise.resolve();

export const updateSettings = (patch: Partial<SettingsRow>) =>
  Object.keys(patch).length
    ? rest("app_settings", { method: "POST", body: [{ id: 1, ...patch }], prefer: UPSERT })
    : Promise.resolve();

export const upsertMessages = (rows: MessageRow[]) =>
  rows.length ? rest("jarvis_messages", { method: "POST", body: rows, prefer: UPSERT }) : Promise.resolve();

export const saveHistory = (contents: Content[]) =>
  rest("jarvis_history", { method: "POST", body: [{ id: 1, contents }], prefer: UPSERT });

export async function clearJarvis() {
  await Promise.all([rest("jarvis_messages?id=not.is.null", { method: "DELETE" }), saveHistory([])]);
}

/* ---------- Glow (makeup assistant) ---------- */

export async function getGlowProfile(): Promise<Record<string, unknown>> {
  const rows = await rest<{ profile: Record<string, unknown> }[]>("glow_profile?select=profile&id=eq.1");
  return rows[0]?.profile ?? {};
}

export const saveGlowProfile = (profile: Record<string, unknown>) =>
  rest("glow_profile", { method: "POST", body: [{ id: 1, profile }], prefer: UPSERT });

export const getSavedLooks = () =>
  rest<{ id: string; payload: Record<string, unknown> }[]>("glow_looks?select=id,payload&order=created_at.desc&limit=60");

export const saveLook = (id: string, payload: Record<string, unknown>) =>
  rest("glow_looks", { method: "POST", body: [{ id, payload }], prefer: UPSERT });

export const removeLook = (id: string) =>
  rest(`glow_looks?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });

/* ---------- Live location (she shares; the admin page reads) ---------- */

export type ShareReason = "share" | "sos" | "request";

export interface ShareRow {
  id: string;
  reason: ShareReason;
  started_at: string;
  ends_at: string;
  stopped_at: string | null;
  last_point_at: string | null;
}

export interface PointRow {
  lat: number;
  lng: number;
  accuracy: number | null;
  speed: number | null;
  battery: number | null;
  recorded_at: string;
}

const SHARE_COLS = "id,reason,started_at,ends_at,stopped_at,last_point_at";
const POINT_COLS = "lat,lng,accuracy,speed,battery,recorded_at";

export const createShare = (row: { id: string; reason: ShareReason; ends_at: string }) =>
  rest("location_shares", { method: "POST", body: [row], prefer: "return=minimal" });

export async function getShare(id: string): Promise<ShareRow | null> {
  const rows = await rest<ShareRow[]>(`location_shares?select=${SHARE_COLS}&id=eq.${encodeURIComponent(id)}`);
  return rows[0] ?? null;
}

/** The share running right now, if any (not stopped, not past its end). */
export async function getActiveShare(): Promise<ShareRow | null> {
  const now = new Date().toISOString();
  const rows = await rest<ShareRow[]>(
    `location_shares?select=${SHARE_COLS}&stopped_at=is.null&ends_at=gt.${now}&order=started_at.desc&limit=1`,
  );
  return rows[0] ?? null;
}

export const updateShare = (id: string, patch: Partial<Pick<ShareRow, "stopped_at" | "last_point_at" | "ends_at">>) =>
  rest(`location_shares?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: patch, prefer: "return=minimal" });

export const insertPoints = (rows: (PointRow & { share_id: string })[]) =>
  rows.length ? rest("location_points", { method: "POST", body: rows, prefer: "return=minimal" }) : Promise.resolve();

export const listShares = (limit = 40) =>
  rest<(ShareRow & { location_points: { count: number }[] })[]>(
    `location_shares?select=${SHARE_COLS},location_points(count)&order=started_at.desc&limit=${limit}`,
  );

export const getPoints = (shareId: string, limit = 5000) =>
  rest<PointRow[]>(
    `location_points?select=${POINT_COLS}&share_id=eq.${encodeURIComponent(shareId)}&order=recorded_at.asc&limit=${limit}`,
  );

export const deleteShare = (id: string) =>
  rest(`location_shares?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" });

/* ---------- Admin login guard (kept in the DB so it holds across server instances) ---------- */

export async function recentAdminFailures(minutes: number): Promise<number> {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const rows = await rest<{ id: number }[]>(`admin_login_failures?select=id&at=gt.${since}&limit=100`);
  return rows.length;
}

export const recordAdminFailure = (ip: string) =>
  rest("admin_login_failures", { method: "POST", body: [{ ip: ip.slice(0, 64) }], prefer: "return=minimal" });

/* ---------- Push tokens (her phone registers; the admin page pings) ---------- */

export interface PushTokenRow {
  token: string;
  platform: string | null;
  status: "unknown" | "ok" | "not_registered";
  last_ticket: string | null;
  ticket_at: string | null;
  last_ping_at: string | null;
}

const PUSH_COLS = "token,platform,status,last_ticket,ticket_at,last_ping_at";

/** Upsert a token her phone sent (resets status to 'unknown' so a stale uninstall flag clears). */
export const savePushToken = (token: string, platform: string | null) =>
  rest("push_tokens", {
    method: "POST",
    body: [{ token, platform, status: "unknown", updated_at: new Date().toISOString() }],
    prefer: "resolution=merge-duplicates,return=minimal",
  });

export const listPushTokens = () => rest<PushTokenRow[]>(`push_tokens?select=${PUSH_COLS}&order=updated_at.desc`);

export const updatePushToken = (token: string, patch: Partial<PushTokenRow>) =>
  rest(`push_tokens?token=eq.${encodeURIComponent(token)}`, {
    method: "PATCH",
    body: { ...patch, updated_at: new Date().toISOString() },
    prefer: "return=minimal",
  });

export const deletePushToken = (token: string) =>
  rest(`push_tokens?token=eq.${encodeURIComponent(token)}`, { method: "DELETE" });

/* ---------- Location requests (admin asks; her phone fulfils, visibly) ---------- */

export interface LocationRequestRow {
  id: string;
  status: "pending" | "done";
  share_id: string | null;
  created_at: string;
}

export const createLocationRequest = (id: string) =>
  rest("location_requests", { method: "POST", body: [{ id }], prefer: "return=minimal" });

/** The newest request still waiting to be picked up by her phone, if any. */
export async function getPendingRequest(): Promise<LocationRequestRow | null> {
  const rows = await rest<LocationRequestRow[]>(
    "location_requests?select=id,status,share_id,created_at&status=eq.pending&order=created_at.desc&limit=1",
  );
  return rows[0] ?? null;
}

export const markRequestDone = (id: string, shareId: string | null) =>
  rest(`location_requests?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { status: "done", share_id: shareId, done_at: new Date().toISOString() },
    prefer: "return=minimal",
  });

/* ---------- Music: his Spotify account + her dedications to him ---------- */

export interface SpotifyAccountRow {
  refresh_token: string;
  access_token: string | null;
  access_expires_at: string | null;
  authorized_at: string;
  display_name: string | null;
  for_her_playlist: string | null;
  us_playlist: string | null;
  from_her_playlist: string | null;
}

const SPOTIFY_COLS =
  "refresh_token,access_token,access_expires_at,authorized_at,display_name,for_her_playlist,us_playlist,from_her_playlist";

export async function getSpotifyAccount(): Promise<SpotifyAccountRow | null> {
  const rows = await rest<SpotifyAccountRow[]>(`spotify_account?select=${SPOTIFY_COLS}&id=eq.1`);
  return rows[0] ?? null;
}

/**
 * Connecting: insert or replace the single row (id 1). Must include refresh_token: an
 * upsert is an INSERT first, so a partial row fails the NOT NULL check even when the
 * row already exists. Use updateSpotifyAccount for partial changes.
 */
export const saveSpotifyAccount = (row: Partial<SpotifyAccountRow> & { refresh_token: string }) =>
  rest("spotify_account", { method: "POST", body: [{ id: 1, ...row }], prefer: UPSERT });

/** Change some fields of the existing row (tokens after a refresh, playlist ids). */
export const updateSpotifyAccount = (patch: Partial<SpotifyAccountRow>) =>
  rest("spotify_account?id=eq.1", { method: "PATCH", body: patch, prefer: "return=minimal" });

export const deleteSpotifyAccount = () => rest("spotify_account?id=eq.1", { method: "DELETE" });

export interface SongDedicationRow {
  id: number;
  track_id: string;
  title: string;
  artist: string;
  image: string | null;
  note: string | null;
  created_at: string;
}

export const addSongDedication = (row: Omit<SongDedicationRow, "id" | "created_at">) =>
  rest("song_dedications", { method: "POST", body: [row], prefer: "return=minimal" });

export const listSongDedications = (limit = 20) =>
  rest<SongDedicationRow[]>(
    `song_dedications?select=id,track_id,title,artist,image,note,created_at&order=created_at.desc&limit=${limit}`,
  );

/* ---------- Health: daily totals she chose to share ---------- */

export interface HealthDayRow {
  day: string; // YYYY-MM-DD
  steps: number | null;
  distance_km: number | null;
  active_kcal: number | null;
  total_kcal: number | null;
  tdee_kcal: number | null;
  weight_kg: number | null;
  height_cm: number | null;
  updated_at?: string;
}

export const upsertHealthDays = (rows: HealthDayRow[]) =>
  rest("health_daily", { method: "POST", body: rows, prefer: UPSERT });

export const listHealthDays = (days = 30) =>
  rest<HealthDayRow[]>(
    `health_daily?select=day,steps,distance_km,active_kcal,total_kcal,tdee_kcal,weight_kg,height_cm,updated_at&order=day.desc&limit=${days}`,
  );

/** She turned sharing off: forget everything she shared. */
export const deleteAllHealthDays = () => rest("health_daily?day=not.is.null", { method: "DELETE" });

/* ---------- Her busy status (she sets it; the admin page shows it) ---------- */

export interface BusyRow {
  busy: boolean;
  busy_until: string | null;
  note: string | null;
  set_at: string;
}

export async function getBusy(): Promise<BusyRow | null> {
  const rows = await rest<BusyRow[]>("busy_status?select=busy,busy_until,note,set_at&id=eq.1");
  return rows[0] ?? null;
}

export const saveBusy = (row: Omit<BusyRow, "set_at">) =>
  rest("busy_status", { method: "POST", body: [{ id: 1, ...row, set_at: new Date().toISOString() }], prefer: UPSERT });
