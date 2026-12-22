/**
 * POST /api/forms/submit
 *
 * Step 2 of the flow. After any (optional) file has already been uploaded
 * directly to Supabase Storage, the browser posts the form fields plus the
 * returned storage path. The server validates everything, turns the storage
 * path into a short-lived secure link, and emails a notification via Resend.
 *
 * This is reusable, form-agnostic infrastructure. It is intentionally NOT
 * wired to any existing form yet — no existing form posts here.
 *
 * Request:  { formKey, fields: { [label]: value }, replyTo?, filePath? }
 * Response: { success: true }
 */

import { ok, badRequest, serverError, requireMethod, readJsonBody } from "../_lib/http.js";
import { isNonEmptyString, isValidEmail, cleanString, safeSlug } from "../_lib/validation.js";
import { createSignedDownloadUrl } from "../_lib/storage.js";
import { sendFormNotification } from "../_lib/email.js";
import { insertSubmission, markEmailResult } from "../_lib/submissions.js";

const MAX_FIELDS = 40;

/**
 * Per-form server-side rules (defense-in-depth beyond client validation).
 * Only forms listed here are enforced; all other forms are unaffected.
 * `required` = field labels that must be present + non-empty.
 * `consent`  = field label that must equal "yes" (case-insensitive).
 */
const FORM_RULES = {
  "share-your-story": {
    required: ["Story", "Sharing Permission"],
    consent: "Declaration Confirmed",
  },
  "enquiry": {
    required: ["Business Email", "Your Name", "Challenge", "Desired Outcome"],
    consent: "Consent",
  },
  "lets-talk": {
    required: ["Message"],
  },
};

const MIN_FILL_MS = 4000;
const MAX_FORM_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Returns a reason string when the request looks automated, otherwise null.
 * Bots are answered with a fake success so they don't learn to adapt.
 */
function detectSpam({ slug, meta, fields }) {
  if (!meta || typeof meta !== "object") return "missing-meta";

  if (typeof meta.website === "string" && meta.website.trim() !== "") {
    return "honeypot";
  }

  const startedAt = Number(meta.startedAt);
  if (!Number.isFinite(startedAt)) return "missing-timestamp";

  const elapsed = Date.now() - startedAt;
  if (elapsed < MIN_FILL_MS || elapsed > MAX_FORM_AGE_MS) return "timing";

  // Observed bot pattern: the free-text challenge is only digits, never words.
  if (slug === "enquiry" && !/\p{L}/u.test(fields["Challenge"] || "")) {
    return "no-letters-in-challenge";
  }

  return null;
}

export default async function handler(req, res) {
  if (!requireMethod(req, res, ["POST"])) return;

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return badRequest(res, "Invalid request");
  }

  const { formKey, fields, replyTo, filePath, meta } = body || {};

  if (!isNonEmptyString(formKey, { max: 64 })) {
    return badRequest(res, "Missing form identifier");
  }
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) {
    return badRequest(res, "Missing form data");
  }

  const entries = Object.entries(fields);
  if (entries.length === 0 || entries.length > MAX_FIELDS) {
    return badRequest(res, "Invalid form data");
  }
  if (replyTo !== undefined && !isValidEmail(replyTo)) {
    return badRequest(res, "Invalid email address");
  }
  if (filePath !== undefined && !isNonEmptyString(filePath, { max: 512 })) {
    return badRequest(res, "Invalid file reference");
  }

  // Sanitize every field label + value before it reaches the email template.
  const safeFields = {};
  for (const [label, value] of entries) {
    safeFields[cleanString(label, { max: 128 })] = cleanString(String(value ?? ""), { max: 5000 });
  }

  const slug = safeSlug(formKey);

  // Defense-in-depth: enforce required fields + consent server-side for any
  // form that declares rules. Never trust the client alone.
  const rules = FORM_RULES[slug];
  if (rules) {
    for (const label of rules.required || []) {
      if (!isNonEmptyString(safeFields[label])) {
        return badRequest(res, "Please complete all required fields.");
      }
    }
    if (rules.consent && String(safeFields[rules.consent] || "").toLowerCase() !== "yes") {
      return badRequest(res, "Consent is required to submit this form.");
    }
  }

  const spamReason = detectSpam({ slug, meta, fields: safeFields });
  if (spamReason) {
    console.warn(`[forms] Dropped likely spam for "${slug}": ${spamReason}`);
    return ok(res, { id: null });
  }

  // Persist the submission FIRST, so it is never lost even if email fails.
  let submissionId;
  try {
    submissionId = await insertSubmission({
      formKey: slug,
      fields: safeFields,
      replyTo,
      filePath,
    });
  } catch (cause) {
    return serverError(res, cause, "form-submit-persist");
  }

  // Email is best-effort: the submission is already stored, so a delivery
  // failure is recorded on the row but does not fail the request.
  try {
    let fileUrl;
    if (filePath) {
      fileUrl = await createSignedDownloadUrl(filePath);
    }

    await sendFormNotification({
      subject: `New submission: ${safeSlug(formKey)}`,
      fields: safeFields,
      fileUrl,
      ...(replyTo ? { replyTo } : {}),
    });

    await markEmailResult(submissionId, { sent: true });
  } catch (cause) {
    await markEmailResult(submissionId, { sent: false, errorMessage: cause?.message });
  }

  return ok(res, { id: submissionId });
}
