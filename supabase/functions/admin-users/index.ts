// Supabase Edge Function: admin-users
// Server-side account management. The service-role key lives only in the
// Edge Function environment (SUPABASE_SERVICE_ROLE_KEY), never in the browser.
//
// Actions (POST JSON { action, ... }):
//   create_user     { username, full_name, password, email?, phone?, department?,
//                     account_type, role_id?, account_code?, is_admin? }
//   reset_password  { user_id, password }   -> user must change it at next login
//   set_status      { user_id, status: 'active' | 'inactive' }
//   reset_unused_rider_passwords { password }
//                   -> sets one first-login password for every rider who has
//                      never signed in (super admin only); they must change it
//
// Every call is authorised with the CALLER's JWT against has_permission(),
// so the database permission model stays the single source of truth.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// Domain used for auth emails of accounts that log in with a username only.
const LOGIN_DOMAIN = Deno.env.get("LOGIN_EMAIL_DOMAIN") ?? "accounts.alwaad-munjaz.local";

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,40}$/;
const validPassword = (p: unknown) => typeof p === "string" && p.length >= 8 && p.length <= 72;

export function usernameToEmail(username: string) {
  return `${username.toLowerCase()}@${LOGIN_DOMAIN}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);

  // client acting AS the caller (RLS + has_permission apply)
  const caller = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  const { data: userData, error: userErr } = await caller.auth.getUser();
  if (userErr || !userData.user) return json({ error: "unauthorized" }, 401);
  const callerId = userData.user.id;

  const can = async (module: string, action: string) => {
    const { data } = await caller.rpc("has_permission", { p_module: module, p_action: action });
    return data === true;
  };
  const isSuper = async () => {
    const { data } = await caller.rpc("is_super_admin");
    return data === true;
  };
  const audit = (action: string, recordId: string | null, details: Record<string, unknown>) =>
    admin.from("audit_logs").insert({
      user_id: callerId, action, table_name: "profiles", record_id: recordId, details,
    });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }

  try {
    switch (body.action) {
      case "create_user": {
        if (!(await can("users", "create"))) return json({ error: "forbidden" }, 403);
        const username = String(body.username ?? "").trim();
        const fullName = String(body.full_name ?? "").trim();
        const accountType = String(body.account_type ?? "employee");
        if (!USERNAME_RE.test(username)) return json({ error: "invalid_username" }, 400);
        if (!fullName) return json({ error: "full_name_required" }, 400);
        if (!validPassword(body.password)) return json({ error: "weak_password" }, 400);
        if (!["employee", "rider", "admin"].includes(accountType)) return json({ error: "invalid_account_type" }, 400);

        // access-level fields are super-admin only
        const wantsAccess = body.role_id || body.is_admin || accountType === "admin";
        if (wantsAccess && !(await isSuper())) return json({ error: "forbidden_role_assignment" }, 403);

        const contactEmail = body.email ? String(body.email).trim().toLowerCase() : null;
        const { data: created, error } = await admin.auth.admin.createUser({
          email: usernameToEmail(username),
          password: body.password as string,
          email_confirm: true,
          user_metadata: { full_name: fullName },
        });
        if (error || !created.user) return json({ error: "auth_create_failed", message: error?.message }, 400);

        const { error: pErr } = await admin.from("profiles").upsert({
          id: created.user.id,
          username,
          full_name: fullName,
          email: contactEmail,
          phone: body.phone ?? null,
          department: body.department ?? null,
          account_type: accountType,
          account_code: body.account_code ?? null,
          role_id: body.role_id ?? null,
          is_admin: accountType === "admin" || body.is_admin === true,
          status: "active",
          must_reset_password: true,
          created_by: callerId,
        });
        if (pErr) {
          await admin.auth.admin.deleteUser(created.user.id); // keep auth + profiles consistent
          return json({ error: "profile_create_failed", message: pErr.message }, 400);
        }
        await audit("user_created", created.user.id, { username, account_type: accountType, role_id: body.role_id ?? null });
        return json({ id: created.user.id });
      }

      case "reset_password": {
        if (!(await can("users", "edit"))) return json({ error: "forbidden" }, 403);
        const userId = String(body.user_id ?? "");
        if (!validPassword(body.password)) return json({ error: "weak_password" }, 400);
        const { data: target } = await admin.from("profiles").select("is_super_admin").eq("id", userId).single();
        if (!target) return json({ error: "not_found" }, 404);
        if (target.is_super_admin && userId !== callerId && !(await isSuper())) return json({ error: "forbidden" }, 403);
        const { error } = await admin.auth.admin.updateUserById(userId, { password: body.password as string });
        if (error) return json({ error: "reset_failed", message: error.message }, 400);
        await admin.from("profiles").update({ must_reset_password: true }).eq("id", userId);
        await audit("password_reset", userId, {}); // never log the password
        return json({ ok: true });
      }

      case "set_status": {
        if (!(await isSuper())) return json({ error: "forbidden" }, 403);
        const userId = String(body.user_id ?? "");
        const status = String(body.status ?? "");
        if (!["active", "inactive"].includes(status)) return json({ error: "invalid_status" }, 400);
        if (userId === callerId) return json({ error: "cannot_change_own_status" }, 400);
        const { error } = await admin.auth.admin.updateUserById(userId, {
          ban_duration: status === "inactive" ? "876000h" : "none",
        });
        if (error) return json({ error: "status_failed", message: error.message }, 400);
        await admin.from("profiles").update({ status }).eq("id", userId);
        await audit(status === "inactive" ? "account_deactivated" : "account_activated", userId, {});
        return json({ ok: true });
      }

      case "reset_unused_rider_passwords": {
        if (!(await isSuper())) return json({ error: "forbidden" }, 403);
        if (!validPassword(body.password)) return json({ error: "weak_password" }, 400);
        const { data: targets, error: tErr } = await admin.from("profiles").select("id")
          .eq("account_type", "rider").is("last_login_at", null).eq("status", "active");
        if (tErr) return json({ error: "server_error" }, 500);
        let updated = 0;
        const failed: string[] = [];
        for (const t of targets ?? []) {
          const { error } = await admin.auth.admin.updateUserById(t.id, { password: body.password as string });
          if (error) { failed.push(t.id); continue; }
          await admin.from("profiles").update({ must_reset_password: true }).eq("id", t.id);
          updated++;
        }
        await audit("bulk_password_reset", null, { scope: "riders_never_signed_in", updated, failed: failed.length });
        return json({ updated, failed: failed.length });
      }

      default:
        return json({ error: "unknown_action" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
