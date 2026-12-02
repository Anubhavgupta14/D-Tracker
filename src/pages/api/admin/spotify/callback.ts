import { timingSafeEqual } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { connectWithCode, redirectUri, STATE_COOKIE } from "@/server/spotify";

/** Spotify sends him back here after he approves; we store his tokens and set up the playlists. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  // The state cookie is single-use either way.
  res.setHeader("Set-Cookie", `${STATE_COOKIE}=; Path=/api/admin/spotify; Max-Age=0; HttpOnly; SameSite=Lax`);

  const expected = req.cookies?.[STATE_COOKIE] ?? "";
  const got = typeof req.query.state === "string" ? req.query.state : "";
  const ok = expected.length > 0 && expected.length === got.length && timingSafeEqual(Buffer.from(expected), Buffer.from(got));
  if (!ok) return res.redirect(302, "/admin?spotify=state_mismatch");
  if (typeof req.query.error === "string") return res.redirect(302, "/admin?spotify=denied");

  const code = typeof req.query.code === "string" ? req.query.code : "";
  if (!code) return res.redirect(302, "/admin?spotify=no_code");
  try {
    await connectWithCode(code, redirectUri(req.headers.host));
    return res.redirect(302, "/admin?spotify=connected");
  } catch (e) {
    return res.redirect(302, `/admin?spotify=error&message=${encodeURIComponent((e as Error).message.slice(0, 120))}`);
  }
}
