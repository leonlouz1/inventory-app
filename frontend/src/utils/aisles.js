// How an order line's picks read in a cell or a spreadsheet: "A3 60, A7 10"
export function picksText(picks) {
  return (picks || []).filter((p) => p.qty > 0).map((p) => `${p.aisleName} ${p.qty}`).join(", ");
}

// "A1-A5" -> A1..A5, "1-12" -> 1..12, "A3, B7" -> A3, B7
export function parseAisleNames(text) {
  const out = [];
  for (const part of String(text || "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean)) {
    const range = /^([A-Za-z ]*?)(\d+)\s*-\s*\1?(\d+)$/.exec(part);
    if (range) {
      const [, prefix, from, to] = range;
      const a = Number(from);
      const b = Number(to);
      if (b >= a && b - a < 500) {
        for (let n = a; n <= b; n++) out.push(`${prefix}${String(n).padStart(from.length, "0")}`);
        continue;
      }
    }
    out.push(part);
  }
  return [...new Set(out)];
}
