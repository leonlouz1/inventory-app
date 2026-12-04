// Aisle locations inside a warehouse.
//
// The warehouse's on-hand (warehouse_stock) stays the real total. aisle_stock
// says how many of those units sit in each aisle; whatever is left over is
// "Unassigned" and is never stored. So received stock lands in Unassigned until
// someone puts it away, and nothing else about stock has to know about aisles.
//
// Order lines can say which aisle(s) they're picked from (order_line_picks,
// aisleId null = Unassigned). Lines without picks get a suggestion. Shipping
// takes the picked units out of those aisles; un-shipping puts them back.

// Saved picks on orders in these statuses hold aisle stock for that order
const RESERVING_STATUSES = ["DRAFT", "CONFIRMED", "ROUTED", "ALLOCATED"];
const UNASSIGNED = "Unassigned";

const pairKey = (productId, warehouseId) => `${productId}:${warehouseId}`;

// Aisle totals for one product in one warehouse can never be more than its
// on-hand. When on-hand drops without a known aisle (adjustment, upload, a line
// with no picks), take the difference out of the smallest aisle piles first.
async function fitAislesToOnHand(tx, productId, warehouseId) {
  const rows = await tx.aisleStock.findMany({
    where: { productId, qty: { gt: 0 }, aisle: { warehouseId } },
    orderBy: { qty: "asc" },
  });
  if (!rows.length) return;
  const stock = await tx.warehouseStock.findUnique({ where: { productId_warehouseId: { productId, warehouseId } } });
  let over = rows.reduce((s, r) => s + r.qty, 0) - Math.max(0, stock?.onHand ?? 0);
  for (const r of rows) {
    if (over <= 0) break;
    const take = Math.min(r.qty, over);
    // eslint-disable-next-line no-await-in-loop
    await tx.aisleStock.update({ where: { id: r.id }, data: { qty: r.qty - take } });
    over -= take;
  }
}

// Saved picks still count only if they match the line's SKU and warehouse and
// add up to its quantity (a line edit after picking falls back to a suggestion)
function validPicks(line, picks) {
  if (!picks?.length) return false;
  const total = picks.reduce((s, p) => s + p.qty, 0);
  return total === line.quantity && picks.every((p) =>
    p.productId === line.productId && (p.aisleId == null || p.aisle?.warehouseId === line.warehouseId));
}

// What's free to pick per aisle (and Unassigned) for these product/warehouse
// pairs: aisle units minus picks saved on other open orders.
// Returns Map pairKey -> { aisles: [{ id, name, sortOrder, qty, free }], unassigned, unassignedFree }
async function availability(tx, pairs, excludeLineIds = []) {
  const out = new Map();
  if (!pairs.length) return out;
  const productIds = [...new Set(pairs.map((p) => p.productId))];
  const warehouseIds = [...new Set(pairs.map((p) => p.warehouseId))];
  const [aisles, aisleStock, onHand, picks] = await Promise.all([
    tx.warehouseAisle.findMany({ where: { warehouseId: { in: warehouseIds } }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
    tx.aisleStock.findMany({ where: { productId: { in: productIds }, aisle: { warehouseId: { in: warehouseIds } } } }),
    tx.warehouseStock.findMany({ where: { productId: { in: productIds }, warehouseId: { in: warehouseIds } } }),
    tx.orderLinePick.findMany({
      where: {
        productId: { in: productIds },
        orderLineId: { notIn: excludeLineIds },
        orderLine: { warehouseId: { in: warehouseIds }, order: { status: { in: RESERVING_STATUSES } } },
      },
      include: { orderLine: { select: { productId: true, warehouseId: true, quantity: true } }, aisle: true },
    }),
  ]);

  // Only picks that still apply to their line hold stock
  const picksByLine = new Map();
  for (const p of picks) {
    if (!picksByLine.has(p.orderLineId)) picksByLine.set(p.orderLineId, []);
    picksByLine.get(p.orderLineId).push(p);
  }
  const reserved = new Map(); // `${productId}:${aisleId|u}:${warehouseId}` -> qty
  for (const list of picksByLine.values()) {
    const line = list[0].orderLine;
    if (!validPicks(line, list)) continue;
    for (const p of list) {
      const k = `${p.productId}:${p.aisleId ?? "u"}:${line.warehouseId}`;
      reserved.set(k, (reserved.get(k) ?? 0) + p.qty);
    }
  }

  const qtyBy = new Map(aisleStock.map((s) => [`${s.productId}:${s.aisleId}`, s.qty]));
  const onHandBy = new Map(onHand.map((s) => [pairKey(s.productId, s.warehouseId), s.onHand]));
  for (const { productId, warehouseId } of pairs) {
    const key = pairKey(productId, warehouseId);
    if (out.has(key)) continue;
    const list = aisles.filter((a) => a.warehouseId === warehouseId).map((a) => {
      const qty = qtyBy.get(`${productId}:${a.id}`) ?? 0;
      return { id: a.id, name: a.name, sortOrder: a.sortOrder, qty, free: Math.max(0, qty - (reserved.get(`${productId}:${a.id}:${warehouseId}`) ?? 0)) };
    });
    const unassigned = Math.max(0, (onHandBy.get(key) ?? 0) - list.reduce((s, a) => s + a.qty, 0));
    out.set(key, {
      aisles: list,
      unassigned,
      unassignedFree: Math.max(0, unassigned - (reserved.get(`${productId}:u:${warehouseId}`) ?? 0)),
    });
  }
  return out;
}

// Suggest picks for one line from what's free: biggest aisle piles first (so
// the picker visits as few aisles as possible), then Unassigned. Anything short
// is still listed under Unassigned so the picks add up to the line.
// Mutates `avail` so lines suggested together don't claim the same units.
function suggest(line, avail) {
  let left = line.quantity;
  const picks = [];
  if (avail) {
    const aisles = [...avail.aisles].filter((a) => a.free > 0).sort((a, b) => b.free - a.free || a.sortOrder - b.sortOrder);
    for (const a of aisles) {
      if (left <= 0) break;
      const take = Math.min(a.free, left);
      picks.push({ aisleId: a.id, aisleName: a.name, qty: take });
      a.free -= take;
      left -= take;
    }
  }
  if (left > 0) {
    picks.push({ aisleId: null, aisleName: UNASSIGNED, qty: left });
    if (avail) avail.unassignedFree = Math.max(0, avail.unassignedFree - left);
  }
  return picks;
}

// Picks to show for each line: { picks: [{ aisleId, aisleName, qty }], suggested }.
// Open lines without valid saved picks get a suggestion; shipped/cancelled
// lines only show what was saved. lines need id, productId, warehouseId,
// quantity, shipDate and an `open` flag.
async function picksForLines(tx, lines) {
  const result = new Map();
  if (!lines.length) return result;
  const saved = await tx.orderLinePick.findMany({
    where: { orderLineId: { in: lines.map((l) => l.id) } },
    include: { aisle: true },
    orderBy: { id: "asc" },
  });
  const savedByLine = new Map();
  for (const p of saved) {
    if (!savedByLine.has(p.orderLineId)) savedByLine.set(p.orderLineId, []);
    savedByLine.get(p.orderLineId).push(p);
  }

  const needSuggestion = [];
  for (const line of lines) {
    const list = savedByLine.get(line.id);
    if (validPicks(line, list)) {
      result.set(line.id, { picks: list.map((p) => ({ aisleId: p.aisleId, aisleName: p.aisle?.name ?? UNASSIGNED, qty: p.qty })), suggested: false });
    } else if (line.open && line.warehouseId) {
      needSuggestion.push(line);
    } else {
      result.set(line.id, { picks: [], suggested: false });
    }
  }
  if (needSuggestion.length) {
    const avail = await availability(tx, needSuggestion.map((l) => ({ productId: l.productId, warehouseId: l.warehouseId })));
    // Earliest ship date gets first claim on the best aisles
    const ordered = [...needSuggestion].sort((a, b) => new Date(a.shipDate) - new Date(b.shipDate) || a.id - b.id);
    for (const line of ordered) {
      result.set(line.id, { picks: suggest(line, avail.get(pairKey(line.productId, line.warehouseId))), suggested: true });
    }
  }
  return result;
}

// Save a line's picks, replacing what was there
async function savePicks(tx, line, picks) {
  await tx.orderLinePick.deleteMany({ where: { orderLineId: line.id } });
  const rows = picks.filter((p) => p.qty > 0).map((p) => ({ orderLineId: line.id, productId: line.productId, aisleId: p.aisleId ?? null, qty: p.qty }));
  if (rows.length) await tx.orderLinePick.createMany({ data: rows });
}

// Shipping a line: lock in its picks (saving the suggestion if none were set)
// and take those units out of their aisles. Call before on-hand is lowered.
async function takePicksForShipping(tx, line) {
  const saved = await tx.orderLinePick.findMany({ where: { orderLineId: line.id }, include: { aisle: true } });
  let picks = saved;
  if (!validPicks(line, saved)) {
    const avail = await availability(tx, [{ productId: line.productId, warehouseId: line.warehouseId }], [line.id]);
    const suggestion = suggest(line, avail.get(pairKey(line.productId, line.warehouseId)));
    await savePicks(tx, line, suggestion);
    picks = suggestion;
  }
  for (const p of picks) {
    if (!p.aisleId) continue;
    const where = { productId_aisleId: { productId: line.productId, aisleId: p.aisleId } };
    // eslint-disable-next-line no-await-in-loop
    const row = await tx.aisleStock.findUnique({ where });
    // eslint-disable-next-line no-await-in-loop
    if (row) await tx.aisleStock.update({ where, data: { qty: Math.max(0, row.qty - p.qty) } });
  }
}

// Un-shipping a line: put its picked units back into their aisles. Call after
// on-hand is raised.
async function returnPicksFromShipping(tx, line) {
  const picks = await tx.orderLinePick.findMany({ where: { orderLineId: line.id, productId: line.productId, aisleId: { not: null } } });
  for (const p of picks) {
    // eslint-disable-next-line no-await-in-loop
    await tx.aisleStock.upsert({
      where: { productId_aisleId: { productId: line.productId, aisleId: p.aisleId } },
      update: { qty: { increment: p.qty } },
      create: { productId: line.productId, aisleId: p.aisleId, qty: p.qty },
    });
  }
  await fitAislesToOnHand(tx, line.productId, line.warehouseId);
}

module.exports = {
  UNASSIGNED, RESERVING_STATUSES, pairKey, fitAislesToOnHand, availability, suggest, picksForLines, savePicks,
  takePicksForShipping, returnPicksFromShipping, validPicks,
};
