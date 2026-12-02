import { randomBytes } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { isAdmin } from "@/server/admin";
import { authorizeUrl, redirectUri, spotifyConfig, STATE_COOKIE } from "@/server/spotify";

/**
 * Admin only (a link on the admin page). Sends him to Spotify to connect his account.
 * A one-time `state` goes in a short-lived cookie: the callback can't rely on the admin
 * cookie (SameSite=Strict isn't sent when Spotify redirects back), so it checks this.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (!isAdmin(req)) return res.redirect(302, "/admin");
  if (!spotifyConfig().ready) return res.redirect(302, "/admin?spotify=not_configured");

  const state = randomBytes(24).toString("base64url");
  const secure = req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  res.setHeader(
    "Set-Cookie",
    `${STATE_COOKIE}=${state}; Path=/api/admin/spotify; Max-Age=600; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`,
  );
  return res.redirect(302, authorizeUrl(state, redirectUri(req.headers.host)));
}
