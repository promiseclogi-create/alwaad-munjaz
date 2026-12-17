import {
  LayoutDashboard, Bike, Package, TrendingUp, MapPin, Store, Users, CalendarCheck, FileSignature, CalendarOff,
  ArrowDownCircle, ArrowUpCircle, HandCoins, Wallet, FileBarChart, Car, Wrench, BarChart3, ClipboardList,
  UserCog, ShieldCheck, Upload, Bell, ScrollText, Settings, type LucideIcon,
} from 'lucide-react';

export interface NavItem { key: string; path: string; icon: LucideIcon; module: string; phase?: number }
export interface NavGroup { key: string; items: NavItem[] }

// `module` is the permission module that must have "view" for the item to show.
// `phase` marks modules whose screens arrive in a later build phase.
export const NAV: NavGroup[] = [
  { key: 'main', items: [{ key: 'dashboard', path: '/', icon: LayoutDashboard, module: 'dashboard' }] },
  { key: 'operations', items: [
    { key: 'riders', path: '/riders', icon: Bike, module: 'riders', phase: 3 },
    { key: 'orders', path: '/orders', icon: Package, module: 'orders', phase: 3 },
    { key: 'performance', path: '/performance', icon: TrendingUp, module: 'performance', phase: 3 },
    { key: 'cities', path: '/cities', icon: MapPin, module: 'cities', phase: 3 },
    { key: 'platforms', path: '/platforms', icon: Store, module: 'platforms', phase: 3 },
  ] },
  { key: 'hr', items: [
    { key: 'employees', path: '/employees', icon: Users, module: 'employees', phase: 3 },
    { key: 'attendance', path: '/attendance', icon: CalendarCheck, module: 'attendance', phase: 3 },
    { key: 'contracts', path: '/contracts', icon: FileSignature, module: 'contracts', phase: 3 },
    { key: 'leave', path: '/leave', icon: CalendarOff, module: 'leave', phase: 3 },
  ] },
  { key: 'finance', items: [
    { key: 'income', path: '/income', icon: ArrowDownCircle, module: 'income', phase: 4 },
    { key: 'expenses', path: '/expenses', icon: ArrowUpCircle, module: 'expenses', phase: 4 },
    { key: 'advances', path: '/advances', icon: HandCoins, module: 'advances', phase: 4 },
    { key: 'payroll', path: '/payroll', icon: Wallet, module: 'payroll', phase: 4 },
    { key: 'finance_reports', path: '/finance-reports', icon: FileBarChart, module: 'finance_reports', phase: 4 },
  ] },
  { key: 'fleet', items: [
    { key: 'vehicles', path: '/vehicles', icon: Car, module: 'vehicles', phase: 5 },
    { key: 'maintenance', path: '/maintenance', icon: Wrench, module: 'maintenance', phase: 5 },
  ] },
  { key: 'reports', items: [
    { key: 'ops_reports', path: '/reports/operations', icon: BarChart3, module: 'ops_reports', phase: 5 },
    { key: 'finance_reports', path: '/reports/finance', icon: FileBarChart, module: 'finance_reports', phase: 5 },
    { key: 'hr_reports', path: '/reports/employees', icon: ClipboardList, module: 'hr_reports', phase: 5 },
  ] },
  { key: 'admin', items: [
    { key: 'users', path: '/admin/users', icon: UserCog, module: 'users' },
    { key: 'roles', path: '/admin/roles', icon: ShieldCheck, module: 'roles' },
    { key: 'data_import', path: '/admin/import', icon: Upload, module: 'data_import', phase: 2 },
    { key: 'notifications', path: '/admin/notifications', icon: Bell, module: 'notifications', phase: 5 },
    { key: 'audit_logs', path: '/admin/audit', icon: ScrollText, module: 'audit_logs' },
    { key: 'settings', path: '/admin/settings', icon: Settings, module: 'settings', phase: 5 },
  ] },
];

export const PLANNED_ROUTES = NAV.flatMap((g) => g.items).filter((i) => i.phase);
