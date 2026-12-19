// Faithful model of the merge step in libs/stats.ts bumpStatWindows L62-67 (the part before the SQL upsert L69-85).
// Comment L49-51: duplicate PK in one INSERT errors, so duplicates must be merged first via Map.
let dupInRows: boolean = false;
let mergedTotal: number = 0;
export const bump = (ids: ("a" | "b" | "")[]) => {
  const counts = new Map<string, number>();
  for (const id of ids) { if (id) counts.set(id, (counts.get(id) ?? 0) + 1); }
  const rows: string[] = [];
  let total = 0;
  for (const [k, v] of counts) { rows.push(k); total += v; }
  dupInRows = rows.length !== new Set(rows).size;
  mergedTotal = total;
};
export const noDuplicatePkRows = () => dupInRows === false;
