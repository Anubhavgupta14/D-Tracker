/**
 * Expo Push API: send notifications to her phone and read delivery receipts.
 *
 * Basic sending needs no credentials. If EXPO_ACCESS_TOKEN is set (Expo account
 * → "Enhanced Security for Push Notifications"), it's attached as a Bearer token.
 *
 * FCM must be configured on the Expo project for Android pushes to actually land
 * (see docs/ADMIN_SERVER.md, step 0). Without it, tokens still register but
 * nothing is delivered.
 */

const SEND_URL = "https://exp.host/--/api/v2/push/send";
const RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";

export interface PushMessage {
  to: string;
  data?: Record<string, unknown>;
  title?: string;
  body?: string;
  priority?: "default" | "normal" | "high";
  /** Android notification channel; the app creates "messages" with high importance (pops up). */
  channelId?: string;
  sound?: "default" | null;
}

export interface PushTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
}

export interface PushReceipt {
  status: "ok" | "error";
  message?: string;
  details?: { error?: string };
}

function headers(): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (process.env.EXPO_ACCESS_TOKEN) h.authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  return h;
}

/** Send messages; returns one ticket per message, in order. Throws on a transport/HTTP failure. */
export async function sendPush(messages: PushMessage[]): Promise<PushTicket[]> {
  if (!messages.length) return [];
  const res = await fetch(SEND_URL, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: PushTicket[]; errors?: { message?: string }[] };
  if (!res.ok) throw new Error(json.errors?.[0]?.message ?? `Expo push send failed (${res.status})`);
  return json.data ?? [];
}

/** Look up receipts by ticket id. Expo keeps them ~24 h and they take a few minutes to appear. */
export async function getReceipts(ids: string[]): Promise<Record<string, PushReceipt>> {
  if (!ids.length) return {};
  const res = await fetch(RECEIPTS_URL, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ ids }),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: Record<string, PushReceipt> };
  if (!res.ok) throw new Error(`Expo receipts failed (${res.status})`);
  return json.data ?? {};
}

/** True when a ticket or receipt means the app is gone from that device. */
export const isGone = (r: PushTicket | PushReceipt | undefined) =>
  r?.status === "error" && r.details?.error === "DeviceNotRegistered";
