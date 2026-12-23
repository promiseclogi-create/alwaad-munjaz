#!/usr/bin/env python3
"""Turn the company's salary-table Excel files into SQL for salary_systems.

Each sheet = one table with two columns: number of orders, amount.
Usage: python3 -I scripts/salary_tables_to_sql.py config.json > out.sql
config.json: [{"code", "name_ar", "name_en", "file", "uses_distance", "notes", "overflow_rule", "exempt_categories",
               "bands": [{"sheet", "name_ar", "name_en", "min_km", "max_km", "max_inclusive"}]}]
Values are copied exactly as the files show them (cached cell values); nothing is recomputed.
"""
import json, sys
import openpyxl

def q(v):
    if v is None: return 'null'
    if isinstance(v, bool): return 'true' if v else 'false'
    if isinstance(v, (int, float)): return repr(v)
    return "'" + str(v).replace("'", "''") + "'"

def rows_of(path, sheet):
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    ws = wb[sheet] if sheet else wb.worksheets[0]
    out = []
    for i, r in enumerate(ws.iter_rows(values_only=True)):
        if i == 0 or not r or r[0] is None: continue
        o, a = r[0], r[1]
        if not isinstance(o, (int, float)) or not isinstance(a, (int, float)):
            raise SystemExit(f'{path}:{sheet} row {i+1}: not a number: {r[:2]}')
        out.append((int(o), round(float(a), 2)))
    orders = [o for o, _ in out]
    if orders != list(range(1, len(orders) + 1)):
        raise SystemExit(f'{path}:{sheet}: orders are not 1..N without gaps')
    return out

cfg = json.load(open(sys.argv[1]))
print('-- Salary systems loaded from the company files. Safe to run again: it updates in place.')
print('begin;')
for s in cfg:
    print(f"\n-- {s['name_en']} ({s['file'].split('/')[-1]})")
    ex = 'array[' + ','.join(q(c) for c in s.get('exempt_categories', [])) + ']::text[]'
    print(f"insert into public.salary_systems (code, name_ar, name_en, uses_distance, overflow_rule, exempt_categories, notes, source_file) values "
          f"({q(s['code'])}, {q(s['name_ar'])}, {q(s['name_en'])}, {q(s['uses_distance'])}, {q(s.get('overflow_rule', 'last_step'))}, {ex}, {q(s.get('notes'))}, {q(s['file'].split('/')[-1])})\n"
          f"on conflict (code) do update set name_ar = excluded.name_ar, name_en = excluded.name_en, uses_distance = excluded.uses_distance, "
          f"overflow_rule = excluded.overflow_rule, exempt_categories = excluded.exempt_categories, notes = excluded.notes, source_file = excluded.source_file;")
    for i, b in enumerate(s['bands']):
        print(f"insert into public.salary_bands (system_id, sort_order, name_ar, name_en, min_km, max_km, max_inclusive) "
              f"select id, {i}, {q(b['name_ar'])}, {q(b['name_en'])}, {q(b.get('min_km'))}, {q(b.get('max_km'))}, {q(b.get('max_inclusive', False))} "
              f"from public.salary_systems where code = {q(s['code'])}\n"
              f"on conflict (system_id, sort_order) do update set name_ar = excluded.name_ar, name_en = excluded.name_en, "
              f"min_km = excluded.min_km, max_km = excluded.max_km, max_inclusive = excluded.max_inclusive;")
        rows = rows_of(s['file'], b.get('sheet'))
        band = f"(select b.id from public.salary_bands b join public.salary_systems s on s.id = b.system_id where s.code = {q(s['code'])} and b.sort_order = {i})"
        print(f"delete from public.salary_table_rows where band_id = {band} and orders > {len(rows)};")
        vals = ',\n'.join(f'({o},{a:g})' for o, a in rows)
        print(f"insert into public.salary_table_rows (band_id, orders, amount)\nselect {band}, v.o, v.a from (values\n{vals}\n) as v(o, a)\n"
              f"on conflict (band_id, orders) do update set amount = excluded.amount;")
print('commit;')
