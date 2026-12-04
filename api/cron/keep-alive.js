/**
 * GET /api/cron/keep-alive
 *
 * Called once a day by Vercel Cron (see vercel.json) so the Supabase project
 * sees regular activity and is not auto-paused. When CRON_SECRET is set,
 * Vercel sends it as a Bearer token and any other caller is rejected.
 */

import { ok, requireMethod, sendJson, serverError } from "../_lib/http.js";
import { pingDatabase } from "../_lib/submissions.js";

export default async function handler(req, res) {
  if (!requireMethod(req, res, ["GET"])) return;

  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) {
    sendJson(res, 401, { ok: false, error: "Unauthorized" });
    return;
  }

  try {
    await pingDatabase();
    ok(res, { status: "alive", timestamp: new Date().toISOString() });
  } catch (error) {
    serverError(res, error, "keep-alive");
  }
}
