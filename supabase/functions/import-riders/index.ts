// Supabase Edge Function: import-riders
// Server-side rider import. Called by the Data Import screen after the admin
// has previewed, mapped and validated a file.
//
// POST { import_id, activate: boolean, shared_password?: string, rows: RiderRow[] }
// shared_password: one admin-chosen first-login password for every rider
// (still must be changed at first sign-in); otherwise a random one per rider.
// For every row:
//   - skips it if the Rider ID already exists (never overwrites)
//   - creates the rider, optional bank details, and a login whose username
//     is the Rider ID, with a random temporary password the rider must change
// Returns per-row results. Temporary passwords are returned ONCE in this
// response and are never stored or logged.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const LOGIN_DOMAIN = Deno.env.get("LOGIN_EMAIL_DOMAIN") ?? "accounts.alwaad-munjaz.local";
const MAX_ROWS = 2000;

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

interface RiderRow {
  rider_code: string;
  full_name: string;
  full_name_ar?: string | null;
  national_id?: string | null;
  phone?: string | null;
  email?: string | null;
  nationality?: string | null;
  bank_name?: string | null;
  iban?: string | null;
  needs_review?: boolean;
  review_notes?: string | null;
  extra?: Record<string, unknown>;
}
type Result =
  | { rider_code: string; status: "imported"; username: string; temp_password: string }
  | { rider_code: string; status: "skipped" | "failed"; reason: string };

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
function tempPassword(len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  // guarantee at least one digit so it satisfies common password rules
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]);
  chars[len - 1] = "23456789"[bytes[0] % 8];
  return chars.join("");
}
const clean = (v: unknown) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);

  const caller = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } }, auth: { persistSession: false },
  });
  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  const { data: u, error: uErr } = await caller.auth.getUser();
  if (uErr || !u.user) return json({ error: "unauthorized" }, 401);
  const callerId = u.user.id;

  // importing creates logins: needs data_import.approve AND users.create
  for (const [m, a] of [["data_import", "approve"], ["users", "create"]]) {
    const { data } = await caller.rpc("has_permission", { p_module: m, p_action: a });
    if (data !== true) return json({ error: "forbidden" }, 403);
  }

  let body: { import_id?: string; activate?: boolean; shared_password?: string; rows?: RiderRow[] };
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!body.import_id) return json({ error: "import_id_required" }, 400);
  if (!rows.length || rows.length > MAX_ROWS) return json({ error: "invalid_row_count" }, 400);
  const activate = body.activate !== false;
  const shared = typeof body.shared_password === "string" ? body.shared_password : null;
  if (shared !== null && (shared.length < 8 || shared.length > 72)) return json({ error: "weak_password" }, 400);

  const { data: imp } = await admin.from("import_history").select("id,status").eq("id", body.import_id).single();
  if (!imp || imp.status === "imported") return json({ error: "invalid_import" }, 400);

  const { data: riderRole } = await admin.from("roles").select("id").eq("key", "rider").single();

  const results: Result[] = [];
  const seen = new Set<string>();

  for (const raw of rows) {
    const code = clean(raw.rider_code);
    const name = clean(raw.full_name);
    if (!code || !/^[A-Za-z0-9._-]{3,40}$/.test(code)) { results.push({ rider_code: code ?? "", status: "failed", reason: "invalid_rider_id" }); continue; }
    if (!name) { results.push({ rider_code: code, status: "failed", reason: "missing_name" }); continue; }
    if (seen.has(code)) { results.push({ rider_code: code, status: "skipped", reason: "duplicate_in_file" }); continue; }
    seen.add(code);
    const iban = clean(raw.iban)?.replace(/\s+/g, "").toUpperCase() ?? null;
    if (iban && !/^SA\d{22}$/.test(iban)) { results.push({ rider_code: code, status: "failed", reason: "invalid_iban" }); continue; }
    const nationalId = clean(raw.national_id);

    // never overwrite: skip existing rider or account
    const [{ data: exRider }, { data: exAcct }] = await Promise.all([
      admin.from("riders").select("id").eq("rider_code", code).maybeSingle(),
      admin.from("rider_accounts").select("id").eq("account_code", code).maybeSingle(),
    ]);
    if (exRider || exAcct) { results.push({ rider_code: code, status: "skipped", reason: "already_exists" }); continue; }

    let riderId: string | null = null;
    let userId: string | null = null;
    try {
      const { data: rider, error: rErr } = await admin.from("riders").insert({
        rider_code: code, full_name: name, full_name_ar: clean(raw.full_name_ar),
        national_id: nationalId, phone: clean(raw.phone), email: clean(raw.email), nationality: clean(raw.nationality),
        employment_status: activate ? "active" : "pending_review",
        needs_review: !!raw.needs_review, review_notes: clean(raw.review_notes),
        extra: raw.extra ?? {}, import_id: body.import_id,
      }).select("id").single();
      if (rErr) throw new Error(rErr.code === "23505" ? "duplicate_national_id" : rErr.message);
      riderId = rider.id;

      if (iban || clean(raw.bank_name)) {
        const { error: bErr } = await admin.from("rider_bank_accounts").insert({ rider_id: riderId, bank_name: clean(raw.bank_name), iban });
        if (bErr) throw new Error(bErr.message);
      }

      const password = shared ?? tempPassword();
      const { data: created, error: aErr } = await admin.auth.admin.createUser({
        email: `${code.toLowerCase()}@${LOGIN_DOMAIN}`, password, email_confirm: true,
        user_metadata: { full_name: name },
        ...(activate ? {} : { ban_duration: "876000h" }),
      });
      if (aErr || !created.user) throw new Error(aErr?.message ?? "auth_create_failed");
      userId = created.user.id;

      const { error: pErr } = await admin.from("profiles").upsert({
        id: userId, username: code, account_code: code, full_name: name,
        account_type: "rider", role_id: riderRole?.id ?? null,
        status: activate ? "active" : "pending", must_reset_password: true, created_by: callerId,
      });
      if (pErr) throw new Error(pErr.message);

      const { error: lErr } = await admin.from("riders").update({ profile_id: userId }).eq("id", riderId);
      if (lErr) throw new Error(lErr.message);
      const { error: acErr } = await admin.from("rider_accounts").insert({
        account_code: code, username: code, rider_id: riderId, profile_id: userId,
        status: activate ? "active" : "pending", import_id: body.import_id,
      });
      if (acErr) throw new Error(acErr.message);

      // a shared password is already known to the admin: don't echo it back
      results.push({ rider_code: code, status: "imported", username: code, temp_password: shared ? "" : password });
    } catch (e) {
      // roll back this row so nothing half-created remains
      if (userId) await admin.auth.admin.deleteUser(userId);
      if (riderId) await admin.from("riders").delete().eq("id", riderId);
      results.push({ rider_code: code, status: "failed", reason: (e as Error).message });
    }
  }

  const count = (s: string) => results.filter((r) => r.status === s).length;
  const dupes = results.filter((r) => r.status === "skipped").length;
  await admin.from("import_history").update({
    status: count("imported") ? "imported" : "failed",
    total_rows: rows.length, imported_rows: count("imported"), skipped_rows: count("skipped"),
    failed_rows: count("failed"), duplicate_rows: dupes,
    errors: results.filter((r) => r.status !== "imported"), completed_at: new Date().toISOString(),
  }).eq("id", body.import_id);
  await admin.from("audit_logs").insert({
    user_id: callerId, action: "data_import", table_name: "riders", record_id: body.import_id,
    details: { imported: count("imported"), skipped: count("skipped"), failed: count("failed"), activate, password_mode: shared ? "shared" : "random" },
  });

  return json({ results });
});
