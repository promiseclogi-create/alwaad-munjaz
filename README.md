# Alwaad-Munjaz Company Management System
**مؤسسة الوعد المنجز للخدمات اللوجستية** — نظام إدارة الشركة

React + TypeScript + Tailwind CSS front end on Supabase (Postgres, Auth, Storage, Edge Functions).
Arabic (RTL) is the primary language; English (LTR) is fully supported.

## Status
| Phase | Scope | State |
|---|---|---|
| 1 | Brand system, database foundation, auth, roles & permissions, AR/EN shell | **done** |
| 2 | Data Import screen; rider import with logins (username = Rider ID) | **done** |
| 3 | Dashboard, riders, employees, operations, performance | planned |
| 4 | Income, expenses, advances, payroll engine, financial reports | planned |
| 5 | Fleet, notifications, advanced reports, Excel/PDF exports | planned |

## Brand
Colours are extracted from the official logo (`public/brand/logo.png`) and live in
`src/styles/tokens.css`: orange `#F55B01`, charcoal `#1D1D1B`, warm neutrals, and muted
status colours. Solid buttons use `brand-600 #C94A00` so white text passes WCAG AA.
Fonts: IBM Plex Sans Arabic (AR) and Inter (EN).

## Security model
* `profiles` 1:1 with `auth.users`; each has a role, optional per-user overrides
  (`user_permissions`, grant or revoke) and a status.
* `has_permission(module, action)` is the single rule used by **every RLS policy**,
  by the admin edge function and by the UI (via `my_permissions()`).
  Actions: view, create, edit, delete, approve, export.
* Only a **Super Admin** can change roles, permissions, admin flags or account status
  (enforced by RLS + the `profiles_guard` trigger). Nobody can change their own access.
* Inactive accounts have zero permissions and are banned in Supabase Auth.
* Riders only ever see their own rows.
* All sensitive tables are audited by triggers into `audit_logs`, which has no
  update/delete policy.
* Passwords are never stored in app tables. Logins are created server-side by the
  `admin-users` edge function, and users must change the temporary password at first sign-in.
* Username logins map to an internal auth email `<username>@LOGIN_EMAIL_DOMAIN`.

## Setup
1. Create a Supabase project.
2. **Database**: run `supabase/setup.sql` in the SQL Editor
   (or `supabase db push` with the CLI, which applies `supabase/migrations`).
3. **Edge functions**: deploy `supabase/functions/admin-users` and `supabase/functions/import-riders`
   (`supabase functions deploy admin-users`, or Dashboard → Edge Functions → paste the file).
   `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided automatically.
   Optional secrets: `LOGIN_EMAIL_DOMAIN`, `ALLOWED_ORIGIN`.
4. **First Super Admin**: Authentication → Users → Add user (auto-confirm), then run
   `supabase/bootstrap_super_admin.sql` with that email.
5. **Front end**: copy `.env.example` to `.env`, fill in the Project URL and anon key, then
   `npm install && npm run dev`.

## Development
```bash
npm run dev            # local dev server
npm run build          # type-check + production build
npm run lint
npm test               # unit tests (import validation)
./scripts/test-db.sh   # applies migrations to a throwaway local Postgres and runs RLS tests
./scripts/build-setup-sql.sh   # regenerate supabase/setup.sql after changing migrations
```
`test-db.sh` needs PostgreSQL 16 binaries and must run as a non-root user.
