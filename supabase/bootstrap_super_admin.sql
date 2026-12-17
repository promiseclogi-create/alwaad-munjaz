-- Run ONCE in the Supabase SQL Editor, after creating your own login in
-- Authentication > Users > Add user (tick "Auto Confirm User").
-- Replace the email below with the email you used there.
update public.profiles
   set is_super_admin = true,
       is_admin       = true,
       account_type   = 'admin',
       status         = 'active',
       full_name      = coalesce(nullif(full_name, ''), 'Super Admin')
 where email = 'REPLACE_WITH_YOUR_EMAIL';
-- Expect: UPDATE 1
