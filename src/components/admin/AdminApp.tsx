import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { PEOPLE } from "@/lib/config";

/* Leaflet touches `window`, so the map only loads in the browser. */
const AdminMap = dynamic(() => import("./AdminMap"), {
  ssr: false,
  loading: () => <div className="h-[420px] w-full animate-pulse rounded-3xl bg-line" />,
});

interface Share {
  id: string;
  reason: "share" | "sos" | "request";
  started_at: string;
  ends_at: string;
  stopped_at: string | null;
  last_point_at: string | null;
  points?: number;
}

interface Point {
  lat: number;
  lng: number;
  accuracy: number | null;
  speed: number | null;
  battery: number | null;
  recorded_at: string;
}

interface Data {
  active: Share | null;
  shares: Share[];
  selected: string | null;
  points: Point[];
}

type Phase = "checking" | "login" | "ready";

const POLL_MS = 15_000;

export default function AdminApp() {
  const [phase, setPhase] = useState<Phase>("checking");

  useEffect(() => {
    let alive = true;
    fetch("/api/admin/auth")
      .then((r) => r.json())
      .then((j: { admin?: boolean }) => alive && setPhase(j.admin ? "ready" : "login"))
      .catch(() => alive && setPhase("login"));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <div className="app-backdrop" />
      <main className="relative z-10 mx-auto min-h-dvh max-w-[980px] px-5 py-8">
        {phase === "checking" && (
          <div className="grid min-h-[70dvh] place-items-center">
            <span className="float text-5xl">🛰️</span>
          </div>
        )}
        {phase === "login" && <AdminLogin onIn={() => setPhase("ready")} />}
        {phase === "ready" && <Dashboard onLocked={() => setPhase("login")} />}
      </main>
    </>
  );
}

/* ---------------- Login ---------------- */

function AdminLogin({ onIn }: { onIn: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passcode: code.trim() }),
      });
      const j = (await res.json().catch(() => ({}))) as { admin?: boolean; error?: string };
      if (res.ok && j.admin) return onIn();
      setError(j.error ?? "That didn't work.");
      setCode("");
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-[80dvh] place-items-center">
      <form onSubmit={submit} className="card w-full max-w-[400px] p-7 text-center">
        <p className="text-5xl">🛰️</p>
        <h1 className="mt-3 font-display text-2xl font-semibold">Admin</h1>
        <p className="mt-1 text-sm text-ink-soft">Enter the admin passcode.</p>
        <input
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="date-input mt-5 text-center tracking-[0.5em]"
          aria-label="Admin passcode"
          placeholder="••••"
        />
        {error && <p className="mt-2 text-sm font-semibold text-berry">{error}</p>}
        <button type="submit" disabled={busy} className="btn btn-primary mt-5 w-full disabled:opacity-60">
          {busy ? "Checking…" : "Open admin"}
        </button>
      </form>
    </div>
  );
}

/* ---------------- Dashboard ---------------- */

function Dashboard({ onLocked }: { onLocked: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [want, setWant] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [follow, setFollow] = useState(true);
  // "Now" for the "2 min ago" labels; ticks with the poll so render stays pure.
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(
    async (share: string | null) => {
      try {
        const res = await fetch(`/api/admin/location${share ? `?share=${encodeURIComponent(share)}` : ""}`);
        if (res.status === 401) return onLocked();
        const j = (await res.json()) as Data & { error?: string };
        if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
        setData(j);
        setError("");
        setNow(Date.now());
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [onLocked],
  );

  // Load now, then keep it fresh (also re-renders the "2 min ago" labels).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicking off the initial async load
    void load(want);
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load(want);
      setNow(Date.now());
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load, want]);

  const signOut = async () => {
    await fetch("/api/admin/auth", { method: "DELETE" }).catch(() => {});
    onLocked();
  };

  const remove = async (s: Share) => {
    if (!confirm(`Delete the location history from ${fmtDateTime(s.started_at)}? This can't be undone.`)) return;
    await fetch(`/api/admin/location?share=${encodeURIComponent(s.id)}`, { method: "DELETE" });
    if (want === s.id) setWant(null);
    void load(want === s.id ? null : want);
  };

  const active = data?.active ?? null;
  const selected = data?.shares.find((s) => s.id === data.selected) ?? null;
  const points = data?.points ?? [];
  const last = points[points.length - 1];
  const viewingLive = Boolean(active && selected && active.id === selected.id);

  return (
    <div className="space-y-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <p className="eyebrow">Admin</p>
          <h1 className="font-display text-3xl font-semibold">{PEOPLE.her}&apos;s location</h1>
        </div>
        <button className="btn btn-ghost" onClick={signOut}>
          Sign out
        </button>
      </header>

      {error && <p className="card p-4 text-sm font-semibold text-berry">{error}</p>}

      <BusyBadge onLocked={onLocked} />

      <StatusCard active={active} last={viewingLive ? last : undefined} now={now} />

      <Controls hasActive={Boolean(active)} onRequested={() => void load(null)} onLocked={onLocked} />

      <Compose onLocked={onLocked} />

      <HealthCard onLocked={onLocked} />

      <SpotifyCard onLocked={onLocked} />

      {selected ? (
        <section className="card space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-display text-lg font-semibold">
                {shareLabel(selected.reason)} · {fmtDateTime(selected.started_at)}
              </p>
              <p className="text-sm text-ink-soft">
                {points.length} point{points.length === 1 ? "" : "s"}
                {last ? ` · latest ${fmtTime(last.recorded_at)}` : ""}
                {points.length >= 5000 ? " (showing the first 5,000)" : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {viewingLive && (
                <label className="chip cursor-pointer select-none" aria-pressed={follow}>
                  <input type="checkbox" className="sr-only" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
                  Follow her
                </label>
              )}
              {last && (
                <a className="btn btn-primary" href={mapsLink(last)} target="_blank" rel="noreferrer">
                  Open in Google Maps
                </a>
              )}
            </div>
          </div>
          {points.length ? (
            <AdminMap points={points} shareId={selected.id} follow={viewingLive && follow} />
          ) : (
            <p className="rounded-3xl bg-bg p-8 text-center text-ink-soft">No points yet. Her phone sends one about every 30 seconds.</p>
          )}
        </section>
      ) : (
        data && <p className="card p-8 text-center text-ink-soft">{PEOPLE.her} hasn&apos;t shared her location yet.</p>
      )}

      {data && data.shares.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-xl font-semibold">History</h2>
          <ul className="card divide-y divide-line p-2">
            {data.shares.map((s) => {
              const on = s.id === data.selected;
              const live = active?.id === s.id;
              return (
                <li key={s.id} className={`flex flex-wrap items-center gap-3 rounded-2xl p-3 ${on ? "bg-accent-soft" : ""}`}>
                  <span className="text-2xl">{s.reason === "sos" ? "🚨" : "📍"}</span>{/* request & share share the pin */}
                  <button className="min-w-0 flex-1 text-left" onClick={() => setWant(s.id)}>
                    <p className="font-semibold">
                      {fmtDateTime(s.started_at)} → {fmtTime(s.stopped_at ?? s.ends_at)}
                      {live && <span className="ml-2 rounded-full bg-mint-soft px-2 py-0.5 text-xs font-bold text-mint">LIVE</span>}
                    </p>
                    <p className="text-sm text-ink-soft">
                      {s.reason === "sos" ? "Help mode" : s.reason === "request" ? "You requested" : "She shared"} ·{" "}
                      {s.points ?? 0} points
                      {s.stopped_at && !live ? " · stopped by her" : ""}
                    </p>
                  </button>
                  <button className="btn btn-ghost text-sm" onClick={() => remove(s)} aria-label="Delete this history">
                    Delete
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

/* ---------------- Controls: request a location + check the install ---------------- */

interface DeviceStatus {
  platform: string | null;
  status: "unknown" | "ok" | "not_registered";
  last_ping_at: string | null;
  awaiting_receipt: boolean;
}

function Controls({
  hasActive,
  onRequested,
  onLocked,
}: {
  hasActive: boolean;
  onRequested: () => void;
  onLocked: () => void;
}) {
  const [busy, setBusy] = useState<"req" | "ping" | null>(null);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [devices, setDevices] = useState<DeviceStatus[] | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/app-status");
      if (res.status === 401) return onLocked();
      const j = (await res.json()) as { devices?: DeviceStatus[]; error?: string };
      if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
      setDevices(j.devices ?? []);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [onLocked]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicking off the initial async load
    void loadStatus();
  }, [loadStatus]);

  const request = async () => {
    setBusy("req");
    setErr("");
    setNote("");
    try {
      const res = await fetch("/api/admin/request-location", { method: "POST" });
      const j = (await res.json()) as { ok?: boolean; sent?: number; devices?: number; error?: string };
      if (res.status === 401) return onLocked();
      if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
      setNote(
        `Request sent to ${j.sent}/${j.devices} device${j.devices === 1 ? "" : "s"}. Her phone will show a notice and start sharing — watch the map below. If it's off or offline, it'll share the next time she opens the app.`,
      );
      // Give the phone a moment to start the share, then refresh the map.
      setTimeout(onRequested, 6000);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const ping = async () => {
    setBusy("ping");
    setErr("");
    setNote("");
    try {
      const res = await fetch("/api/admin/app-status", { method: "POST" });
      const j = (await res.json()) as { pinged?: number; note?: string; error?: string };
      if (res.status === 401) return onLocked();
      if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
      setNote(j.note ?? "Ping sent.");
      void loadStatus();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const statusText = (d: DeviceStatus) =>
    d.status === "ok"
      ? "✅ Installed"
      : d.status === "not_registered"
        ? "❌ Looks uninstalled"
        : d.awaiting_receipt
          ? "⏳ Checking… (result in ~15 min)"
          : "— Not checked yet";

  return (
    <section className="card space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">Request &amp; status</h2>
          <p className="text-sm text-ink-soft">
            {hasActive ? "She's already sharing live right now." : "Ask her phone to share its location, or check the app is still installed."}
          </p>
        </div>
        <button className="btn btn-primary" disabled={busy !== null} onClick={request}>
          {busy === "req" ? "Sending…" : "📍 Request her location"}
        </button>
      </div>

      <div className="rounded-2xl bg-bg p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold">Is the app installed?</p>
          <div className="flex items-center gap-2">
            <button className="btn btn-ghost text-sm" disabled={busy !== null} onClick={ping}>
              {busy === "ping" ? "Pinging…" : "Ping to check"}
            </button>
            <button className="btn btn-ghost text-sm" onClick={() => void loadStatus()}>
              Refresh
            </button>
          </div>
        </div>
        {devices === null ? (
          <p className="mt-2 text-sm text-ink-soft">Loading…</p>
        ) : devices.length === 0 ? (
          <p className="mt-2 text-sm text-ink-soft">No device registered yet. Open the app on her phone once while signed in.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {devices.map((d, i) => (
              <li key={i} className="flex items-center justify-between text-sm">
                <span>{statusText(d)}</span>
                <span className="text-ink-soft">
                  {d.platform ?? "device"}
                  {d.last_ping_at ? ` · pinged ${fmtDateTime(d.last_ping_at)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-ink-soft">
          A phone that&apos;s off or offline can&apos;t be checked — &quot;uninstalled&quot; means probably, not for sure.
        </p>
      </div>

      {note && <p className="text-sm font-semibold text-mint">{note}</p>}
      {err && <p className="text-sm font-semibold text-berry">{err}</p>}
    </section>
  );
}

/* ---------------- Compose: one notification, written by you, sent when you press send ---------------- */

const OPEN_CHOICES = [
  { id: "app", label: "Just open the app" },
  { id: "surprise", label: "Her portrait surprise" },
  { id: "jarvis", label: "Jarvis" },
  { id: "care", label: "Comfort Corner" },
] as const;

function Compose({ onLocked }: { onLocked: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [open, setOpen] = useState<(typeof OPEN_CHOICES)[number]["id"]>("app");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim() || busy) return;
    if (!confirm(`Send this to ${PEOPLE.her}'s phone now?\n\n${title.trim()}\n${body.trim()}`)) return;
    setBusy(true);
    setErr("");
    setNote("");
    try {
      const res = await fetch("/api/admin/notify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, body, open }),
      });
      if (res.status === 401) return onLocked();
      const j = (await res.json()) as { sent?: number; devices?: number; problems?: string[]; error?: string };
      if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
      if (!j.sent) throw new Error(j.problems?.[0] ?? "Expo didn't accept it for any device.");
      setNote(`Sent to ${j.sent}/${j.devices} device${j.devices === 1 ? "" : "s"}. It pops up as soon as her phone is online.`);
      setTitle("");
      setBody("");
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={send} className="card space-y-4 p-4 sm:p-5">
      <div>
        <h2 className="font-display text-lg font-semibold">Send {PEOPLE.her} a notification</h2>
        <p className="text-sm text-ink-soft">Only what you write here, only when you press send. Nothing automatic.</p>
      </div>
      <label className="block space-y-1">
        <span className="text-sm font-semibold">Title</span>
        <input
          className="date-input"
          value={title}
          maxLength={65}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Something's waiting for you 🎁"
        />
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-semibold">Message</span>
        <textarea
          className="date-input min-h-24 resize-y"
          value={body}
          maxLength={240}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Open Jarvis when you get a minute 💗"
        />
        <span className="block text-right text-xs text-ink-soft">{body.length}/240</span>
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-semibold">When she taps it, open</span>
        <select className="date-input" value={open} onChange={(e) => setOpen(e.target.value as typeof open)}>
          {OPEN_CHOICES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>

      {(title.trim() || body.trim()) && (
        <div className="rounded-2xl bg-bg p-3" aria-label="Preview">
          <p className="text-xs font-semibold text-ink-soft">Jarvis · now</p>
          <p className="font-semibold">{title.trim() || "Title"}</p>
          <p className="text-sm">{body.trim() || "Message"}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink-soft">Needs the new APK on her phone (push only works from that build).</p>
        <button className="btn btn-primary" type="submit" disabled={busy || !title.trim() || !body.trim()}>
          {busy ? "Sending…" : "🔔 Send now"}
        </button>
      </div>
      {note && <p className="text-sm font-semibold text-mint">{note}</p>}
      {err && <p className="text-sm font-semibold text-berry">{err}</p>}
    </form>
  );
}

/* ---------------- Her busy status (a Jarvis status she sets; not her phone's DND) ---------------- */

interface Busy {
  busy: boolean;
  until: string | null;
  note: string | null;
  since: string | null;
}

function BusyBadge({ onLocked }: { onLocked: () => void }) {
  const [busy, setBusy] = useState<Busy | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/status");
      if (res.status === 401) return onLocked();
      if (res.ok) setBusy((await res.json()) as Busy);
    } catch {
      /* keep the last known status */
    }
  }, [onLocked]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicking off the initial async load
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 30_000);
    return () => clearInterval(t);
  }, [load]);

  if (!busy) return null;
  return (
    <div className={`card flex items-center gap-4 p-4 ${busy.busy ? "ring-2 ring-berry" : ""}`}>
      <span className={`h-3 w-3 shrink-0 rounded-full ${busy.busy ? "bg-berry" : "bg-mint"}`} />
      <div className="min-w-0">
        <p className="font-display text-lg font-semibold">
          {busy.busy ? `${PEOPLE.her} is busy` : `${PEOPLE.her} is available`}
          {busy.busy && busy.note ? ` · ${busy.note}` : ""}
        </p>
        <p className="text-sm text-ink-soft">
          {busy.busy
            ? `${busy.until ? `Until ${fmtTime(busy.until)}` : "Until she turns it off"}${busy.since ? ` · since ${fmtTime(busy.since)}` : ""}`
            : busy.since
              ? `Since ${fmtDateTime(busy.since)}`
              : "No busy status set yet"}
        </p>
      </div>
    </div>
  );
}

/* ---------------- Her health: only what she shares from her Today card ---------------- */

interface HealthDay {
  day: string;
  steps: number | null;
  distance_km: number | null;
  active_kcal: number | null;
  total_kcal: number | null;
  tdee_kcal: number | null;
  weight_kg: number | null;
  height_cm: number | null;
  updated_at?: string;
}

const n0 = (v: number | null | undefined) => (v == null ? "—" : Math.round(Number(v)).toLocaleString("en-IN"));
const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });

function HealthCard({ onLocked }: { onLocked: () => void }) {
  const [days, setDays] = useState<HealthDay[] | null>(null);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/health");
      if (res.status === 401) return onLocked();
      const j = (await res.json()) as { days?: HealthDay[]; error?: string };
      if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
      setDays(j.days ?? []);
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [onLocked]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicking off the initial async load
    void load();
  }, [load]);

  const latest = days?.[0];
  const week = (days ?? []).slice(0, 7).filter((d) => d.steps != null);
  const avgSteps = week.length ? week.reduce((s, d) => s + (d.steps ?? 0), 0) / week.length : null;
  const body = (days ?? []).find((d) => d.weight_kg != null || d.height_cm != null || d.tdee_kcal != null);

  return (
    <section className="card space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">👟 {PEOPLE.her}&apos;s health</h2>
          <p className="text-sm text-ink-soft">
            {latest?.updated_at ? `From Health Connect · updated ${fmtDateTime(latest.updated_at)}` : "From Health Connect, when she shares it."}
          </p>
        </div>
        <button className="btn btn-ghost text-sm" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {err && <p className="text-sm font-semibold text-berry">{err}</p>}
      {days === null && !err && <p className="text-sm text-ink-soft">Loading…</p>}
      {days !== null && days.length === 0 && (
        <p className="rounded-2xl bg-bg p-4 text-sm text-ink-soft">
          Nothing shared yet. On her phone, the “Today&apos;s movement” card has a <b>Share with {PEOPLE.him}</b> switch. Once
          she turns it on, her daily steps and calories show up here. If she turns it off, everything shared is deleted.
        </p>
      )}

      {latest && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: latest.day === new Date().toLocaleDateString("en-CA") ? "Steps today" : `Steps ${dayLabel(latest.day)}`, value: n0(latest.steps) },
              { label: "Active kcal", value: n0(latest.active_kcal) },
              { label: "Burned kcal", value: n0(latest.total_kcal) },
              { label: "7-day avg steps", value: n0(avgSteps) },
            ].map((t) => (
              <div key={t.label} className="rounded-2xl bg-bg p-3">
                <p className="text-xs font-semibold text-ink-soft">{t.label}</p>
                <p className="font-display text-xl font-semibold">{t.value}</p>
              </div>
            ))}
          </div>
          {body && (
            <p className="text-sm">
              <span className="font-semibold">TDEE</span> {body.tdee_kcal ? `≈ ${n0(body.tdee_kcal)} kcal/day` : "—"}
              {body.weight_kg ? ` · ${Number(body.weight_kg)} kg` : ""}
              {body.height_cm ? ` · ${body.height_cm} cm` : ""}
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-ink-soft">
                <tr>
                  <th className="py-2 pr-3 font-semibold">Day</th>
                  <th className="py-2 pr-3 font-semibold">Steps</th>
                  <th className="py-2 pr-3 font-semibold">Km</th>
                  <th className="py-2 pr-3 font-semibold">Active</th>
                  <th className="py-2 font-semibold">Burned</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {days!.map((d) => (
                  <tr key={d.day}>
                    <td className="py-2 pr-3">{dayLabel(d.day)}</td>
                    <td className="py-2 pr-3 font-semibold">{n0(d.steps)}</td>
                    <td className="py-2 pr-3">{d.distance_km == null ? "—" : Number(d.distance_km).toFixed(1)}</td>
                    <td className="py-2 pr-3">{n0(d.active_kcal)}</td>
                    <td className="py-2">{n0(d.total_kcal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/* ---------------- Spotify: connect his account (powers her "Us" tab and Jarvis's music) ---------------- */

interface SpotifyState {
  configured: boolean;
  connected: boolean;
  displayName: string | null;
  reconnectBy: string | null;
  daysLeft?: number | null;
  check?: {
    playlists: { key: string; name: string; url: string | null; songs: number | null; error: string | null }[];
    songOfDay: string | null;
    songOfDayError: string | null;
  } | null;
}

const SPOTIFY_RESULT: Record<string, string> = {
  connected: "Spotify connected. Your three playlists are ready in your library.",
  denied: "You cancelled on Spotify's page.",
  state_mismatch: "That sign-in link expired. Press Connect again.",
  not_configured: "Add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET to the server's environment first.",
};

function SpotifyCard({ onLocked }: { onLocked: () => void }) {
  const [state, setState] = useState<SpotifyState | null>(null);
  const [err, setErr] = useState("");
  const [result] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    const r = q.get("spotify");
    if (!r) return "";
    window.history.replaceState(null, "", window.location.pathname);
    return SPOTIFY_RESULT[r] ?? `Spotify: ${q.get("message") ?? r}`;
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/spotify");
      if (res.status === 401) return onLocked();
      const j = (await res.json()) as SpotifyState & { error?: string };
      if (!res.ok) throw new Error(j.error ?? `Error ${res.status}`);
      const daysLeft = j.reconnectBy ? Math.ceil((Date.parse(j.reconnectBy) - Date.now()) / 86_400_000) : null;
      setState({ ...j, daysLeft });
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [onLocked]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- kicking off the initial async load
    void load();
  }, [load]);

  const disconnect = async () => {
    if (!confirm("Disconnect Spotify? Her Us tab stops working until you connect again.")) return;
    await fetch("/api/admin/spotify", { method: "DELETE" }).catch(() => {});
    void load();
  };

  const daysLeft = state?.daysLeft ?? null;

  return (
    <section className="card space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold">🎵 Spotify</h2>
          <p className="text-sm text-ink-soft">
            {!state
              ? "Loading…"
              : !state.configured
                ? "Not set up on the server yet (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET)."
                : state.connected
                  ? `Connected as ${state.displayName ?? "you"}. Add songs to “For ${PEOPLE.her} 💗” to dedicate them.`
                  : `Connect your Spotify to power ${PEOPLE.her}'s Us tab.`}
          </p>
        </div>
        {state?.configured && (
          <div className="flex items-center gap-2">
            <button
              className="btn btn-primary"
              // A full navigation on purpose: this API route redirects to Spotify's sign-in page.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              onClick={() => window.location.assign("/api/admin/spotify/connect")}
            >
              {state.connected ? "Reconnect" : "Connect Spotify"}
            </button>
            {state.connected && (
              <button className="btn btn-ghost text-sm" onClick={disconnect}>
                Disconnect
              </button>
            )}
          </div>
        )}
      </div>
      {state?.connected && daysLeft !== null && (
        <p className={`text-xs ${daysLeft <= 14 ? "font-semibold text-berry" : "text-ink-soft"}`}>
          Spotify makes you reconnect every 6 months: by {fmtDateTime(state.reconnectBy!)} ({daysLeft} days left).
        </p>
      )}
      {state?.check && (
        <div className="space-y-2 rounded-2xl bg-bg p-3 text-sm">
          <p>
            <span className="font-semibold">{PEOPLE.her}&apos;s song of the day right now: </span>
            {state.check.songOfDay ?? (state.check.songOfDayError ? "" : "none yet")}
            {state.check.songOfDayError && <span className="text-berry">error: {state.check.songOfDayError}</span>}
          </p>
          <p className="text-xs text-ink-soft">The app uses exactly these playlists (open them to check you added songs to the right one):</p>
          <ul className="space-y-1">
            {state.check.playlists.map((p) => (
              <li key={p.key} className="flex flex-wrap items-center justify-between gap-2">
                {p.url ? (
                  <a className="font-semibold underline" href={p.url} target="_blank" rel="noreferrer">
                    {p.name}
                  </a>
                ) : (
                  <span className="font-semibold">{p.name}</span>
                )}
                <span className={p.error ? "text-berry" : "text-ink-soft"}>
                  {p.error ?? `${p.songs ?? 0} song${p.songs === 1 ? "" : "s"}`}
                </span>
              </li>
            ))}
          </ul>
          <button className="btn btn-ghost text-sm" onClick={() => void load()}>
            Check again
          </button>
        </div>
      )}
      {result && <p className="text-sm font-semibold text-mint">{result}</p>}
      {err && <p className="text-sm font-semibold text-berry">{err}</p>}
    </section>
  );
}

function StatusCard({ active, last, now }: { active: Share | null; last?: Point; now: number }) {
  if (!active) {
    return (
      <div className="card flex items-center gap-4 p-5">
        <span className="h-3 w-3 rounded-full bg-ink-soft/40" />
        <div>
          <p className="font-display text-lg font-semibold">Not sharing right now</p>
          <p className="text-sm text-ink-soft">When she shares her location (or starts Help mode), it shows up here live.</p>
        </div>
      </div>
    );
  }
  const sos = active.reason === "sos";
  const stale = last ? now - Date.parse(last.recorded_at) > 3 * 60_000 : true;
  return (
    <div className={`card flex flex-wrap items-center gap-4 p-5 ${sos ? "ring-2 ring-berry" : ""}`}>
      <span className="relative flex h-3 w-3">
        <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${sos ? "bg-berry" : "bg-mint"}`} />
        <span className={`relative inline-flex h-3 w-3 rounded-full ${sos ? "bg-berry" : "bg-mint"}`} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-display text-lg font-semibold">
          {sos ? `🚨 ${PEOPLE.her} is in Help mode` : `Sharing live until ${fmtTime(active.ends_at)}`}
        </p>
        <p className="text-sm text-ink-soft">
          {last
            ? `Last update ${ago(last.recorded_at, now)}${last.accuracy ? ` · ±${Math.round(last.accuracy)} m` : ""}${
                last.battery !== null ? ` · 🔋 ${Math.round(last.battery * 100)}%` : ""
              }${last.speed && last.speed > 1 ? ` · moving ${Math.round(last.speed * 3.6)} km/h` : ""}`
            : "Waiting for the first point from her phone…"}
        </p>
        {last && stale && (
          <p className="mt-1 text-sm font-semibold text-berry">
            No update for a few minutes: her phone may be offline or out of signal.
          </p>
        )}
      </div>
    </div>
  );
}

/* ---------------- Helpers ---------------- */

const shareLabel = (reason: Share["reason"]) =>
  reason === "sos" ? "🚨 Help mode" : reason === "request" ? "📍 Requested location" : "📍 Shared location";

const mapsLink = (p: Point) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function ago(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : fmtDateTime(iso);
}
