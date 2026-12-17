export type PermissionAction = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'export';
export const ALL_ACTIONS: PermissionAction[] = ['view', 'create', 'edit', 'delete', 'approve', 'export'];

export type AccountStatus = 'active' | 'inactive' | 'pending';
export type AccountType = 'admin' | 'employee' | 'rider';

export interface Profile {
  id: string;
  account_code: string | null;
  username: string | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  department: string | null;
  account_type: AccountType;
  role_id: string | null;
  is_super_admin: boolean;
  is_admin: boolean;
  status: AccountStatus;
  preferred_lang: 'ar' | 'en';
  must_reset_password: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface Role {
  id: string;
  key: string | null;
  name_ar: string;
  name_en: string;
  description: string | null;
  is_system: boolean;
}

export interface ModuleDef {
  key: string;
  name_ar: string;
  name_en: string;
  group_key: string;
  sort_order: number;
  actions: PermissionAction[];
}

export interface AuditLog {
  id: number;
  user_id: string | null;
  action: string;
  table_name: string | null;
  record_id: string | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  details: Record<string, unknown> | null;
  created_at: string;
}
