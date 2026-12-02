import type { NextApiRequest, NextApiResponse } from "next";
import { DbError, deleteAllHealthDays, upsertHealthDays, type HealthDayRow } from "@/server/db";
import { requireSession, sameOrigin } from "@/server/session";

/**
 * Her phone shares its Health Connect daily totals here, only while she has
 * "Share with Anubhav" switched on in the app.
 *
 * POST { days: [{ day, steps, distance_km, active_kcal, total_kcal, tdee_kcal?, weight_kg?, height_cm? }] }
 * DELETE → she turned sharing off: every shared day is deleted.
 */
export const config = { api: { bodyParser: { sizeLimit: "16kb" } } };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown, min: number, max: number, round = true): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? (round ? Math.round(v) : Math.round(v * 100) / 100) : null;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Forbidden" });
  if (!requireSession(req, res)) return;

  try {
    if (req.method === "DELETE") {
      await deleteAllHealthDays();
      return res.json({ ok: true });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "POST or DELETE" });

    const days = Array.isArray(req.body?.days) ? (req.body.days as Record<string, unknown>[]).slice(0, 31) : [];
    const rows: HealthDayRow[] = days
      .filter((d) => typeof d.day === "string" && DAY.test(d.day))
      .map((d) => ({
        day: d.day as string,
        steps: num(d.steps, 0, 200_000),
        distance_km: num(d.distance_km, 0, 500, false),
        active_kcal: num(d.active_kcal, 0, 20_000),
        total_kcal: num(d.total_kcal, 0, 30_000),
        tdee_kcal: num(d.tdee_kcal, 500, 10_000),
        weight_kg: num(d.weight_kg, 20, 300, false),
        height_cm: num(d.height_cm, 100, 250),
        updated_at: new Date().toISOString(),
      }));
    if (!rows.length) return res.status(400).json({ error: "No days to save" });
    await upsertHealthDays(rows);
    return res.json({ ok: true, saved: rows.length });
  } catch (e) {
    return res.status(e instanceof DbError ? e.status : 500).json({ error: (e as Error).message });
  }
}
