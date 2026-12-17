/** PostgREST returns enum arrays either as JS arrays or as "{a,b}" strings. */
export function parsePgArray<T extends string>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (typeof v === 'string') return v.replace(/^{|}$/g, '').split(',').filter(Boolean) as T[];
  return [];
}
