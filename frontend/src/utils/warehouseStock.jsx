import { useEffect, useMemo, useState } from "react";
import { CheckCircleFilled } from "@ant-design/icons";
import { productsApi } from "../api/inventory";

// Stock per warehouse for order lines: the same numbers as the product page,
// fetched for many SKUs at once and kept briefly so hovering doesn't refetch.

const PENDING_STATUSES = ["CONFIRMED", "ROUTED", "ALLOCATED"];
const TTL_MS = 30000;
const cache = new Map(); // sku -> { at, data }
const inFlight = new Map(); // sku -> promise of the whole batch

export function invalidateWarehouseStock() {
  cache.clear();
}

async function loadStock(skus) {
  const now = Date.now();
  const need = skus.filter((s) => !(cache.get(s)?.at > now - TTL_MS) && !inFlight.has(s));
  if (need.length) {
    const p = productsApi.warehouseStock(need).then((res) => {
      const at = Date.now();
      for (const s of need) cache.set(s, { at, data: res[s] ?? null });
    }).finally(() => need.forEach((s) => inFlight.delete(s)));
    need.forEach((s) => inFlight.set(s, p));
  }
  await Promise.all([...new Set(skus.map((s) => inFlight.get(s)).filter(Boolean))]);
  return Object.fromEntries(skus.map((s) => [s, cache.get(s)?.data ?? null]));
}

// { [sku]: stock } for these SKUs; refreshes when the list or refreshKey changes
export function useWarehouseStock(skus, refreshKey) {
  const key = [...new Set((skus || []).filter(Boolean))].sort().join("\n");
  const [bySku, setBySku] = useState({});
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    loadStock(key.split("\n")).then((r) => live && setBySku(r)).catch(() => {});
    return () => { live = false; };
  }, [key, refreshKey]);
  return bySku;
}

const fmt = (n) => n.toLocaleString();

// Is the line counted in "on orders" already (open order, this warehouse)?
export function lineCountsAt(line, orderStatus) {
  return line && line.warehouseId && PENDING_STATUSES.includes(orderStatus)
    ? { warehouseId: line.warehouseId, quantity: line.quantity }
    : null;
}

// Warehouse dropdown options showing what's available for this line's SKU.
// Warehouses that can fill `qty` get a green check; short ones are greyed.
// `ownLine` (from lineCountsAt) adds back this line's own units where it's
// already counted, so moving or keeping it is judged fairly.
export function warehouseOptions(warehouses, stock, qty, ownLine) {
  return (warehouses || []).map((w) => {
    const row = stock?.warehouses.find((r) => r.id === w.id);
    if (!row) return { value: w.id, label: w.name, title: w.name };
    const own = ownLine?.warehouseId === w.id ? ownLine.quantity : 0;
    const free = row.available + own;
    const fits = qty > 0 && free >= qty;
    const short = qty > 0 && !fits;
    return {
      value: w.id,
      title: w.name,
      label: (
        <span style={{ display: "flex", justifyContent: "space-between", gap: 8, opacity: short ? 0.55 : 1 }}>
          <span>{fits && <CheckCircleFilled style={{ color: "#52c41a", marginRight: 4 }} />}{w.name}</span>
          <span style={{ color: fits ? "#389e0d" : short ? "#cf1322" : "#888", fontSize: 12 }}>
            {fmt(row.available)} avail{own ? ` + ${fmt(own)} this line` : ""}{short ? ` · short ${fmt(qty - Math.max(free, 0))}` : ""}
          </span>
        </span>
      ),
    };
  });
}

export function useWarehouseOptions(warehouses, stock, qty, ownLine) {
  const ownWh = ownLine?.warehouseId;
  const ownQty = ownLine?.quantity;
  return useMemo(
    () => warehouseOptions(warehouses, stock, qty, ownWh ? { warehouseId: ownWh, quantity: ownQty } : null),
    [warehouses, stock, qty, ownWh, ownQty]
  );
}
