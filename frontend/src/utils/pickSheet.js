// Pick sheet: what to pull for one or more orders, one row per aisle and SKU,
// sorted by aisle so the picker walks the warehouse once. Unassigned is last.
//   Aisle | SKU | Product | Color | Qty | Cases | Order # | Customer | Picked

const COLUMNS = [
  { header: "Aisle", width: 12 },
  { header: "SKU", width: 11 },
  { header: "Product", width: 34, wrap: true },
  { header: "Color", width: 12, wrap: true },
  { header: "Qty", width: 8, align: "right" },
  { header: "Cases", width: 8, align: "right" },
  { header: "Order #", width: 13, wrap: true },
  { header: "Customer", width: 20, wrap: true },
  { header: "Picked", width: 8 },
];
const UNASSIGNED = "Unassigned";
const BORDER = { style: "thin", color: { argb: "FFBFBFBF" } };
const CELL_BORDER = { top: BORDER, left: BORDER, bottom: BORDER, right: BORDER };

// One row per order line and aisle; a line with no picks (no warehouse yet) goes under Unassigned
function pickRows(orders) {
  const rows = [];
  for (const order of orders) {
    for (const line of order.lines || []) {
      const picks = line.picks?.length ? line.picks : [{ aisleName: UNASSIGNED, qty: line.quantity }];
      for (const p of picks) {
        if (!p.qty) continue;
        rows.push({
          aisle: p.aisleName || UNASSIGNED,
          sku: line.sku,
          productName: line.productName,
          color: line.color || "",
          qty: p.qty,
          cases: line.casePack ? Math.round((p.qty / line.casePack) * 100) / 100 : "",
          orderNumber: order.orderNumber,
          customer: order.customer,
          warehouse: line.warehouseName || "No warehouse",
        });
      }
    }
  }
  const byAisle = (a, b) => {
    if (a === b) return 0;
    if (a === UNASSIGNED) return 1;
    if (b === UNASSIGNED) return -1;
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
  };
  return rows.sort((a, b) => a.warehouse.localeCompare(b.warehouse) || byAisle(a.aisle, b.aisle) || a.sku.localeCompare(b.sku) || a.orderNumber.localeCompare(b.orderNumber));
}

// { title, fileName, orders } — orders as the orders API returns them (lines with picks)
export async function downloadPickSheet({ title, fileName, orders }) {
  const rows = pickRows(orders);
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Pick Sheet", {
    pageSetup: {
      orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
      margins: { left: 0.3, right: 0.3, top: 0.5, bottom: 0.5, header: 0.3, footer: 0.3 },
    },
    headerFooter: { oddFooter: "Page &P of &N" },
  });
  COLUMNS.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; });

  ws.addRow([`Pick Sheet · ${title}`]).font = { bold: true, size: 14 };
  const info = [
    ["Printed", new Date().toLocaleDateString()],
    ["Orders", orders.map((o) => o.orderNumber).join(", ")],
    ["Total units", rows.reduce((s, r) => s + r.qty, 0)],
  ];
  for (const [label, value] of info) {
    const row = ws.addRow([label, value]);
    row.getCell(1).font = { bold: true };
    ws.mergeCells(row.number, 2, row.number, COLUMNS.length);
    row.getCell(2).alignment = { wrapText: true, vertical: "top", horizontal: "left" };
  }

  // A heading per warehouse when the orders pick from more than one
  const warehouses = [...new Set(rows.map((r) => r.warehouse))];
  let current = null;
  for (const r of rows) {
    if (r.warehouse !== current) {
      current = r.warehouse;
      ws.addRow([]);
      if (warehouses.length > 1) ws.addRow([current]).font = { bold: true, size: 12 };
      const header = ws.addRow(COLUMNS.map((c) => c.header));
      header.eachCell((cell, col) => {
        cell.font = { bold: true };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE7E6E6" } };
        cell.alignment = { wrapText: true, vertical: "middle", horizontal: COLUMNS[col - 1].align || "left" };
        cell.border = CELL_BORDER;
      });
      if (warehouses.length === 1) ws.pageSetup.printTitlesRow = `${header.number}:${header.number}`;
    }
    const row = ws.addRow([r.aisle, r.sku, r.productName, r.color, r.qty, r.cases, r.orderNumber, r.customer, ""]);
    row.getCell(1).font = { bold: true };
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      const c = COLUMNS[col - 1];
      if (!c) return;
      cell.alignment = { wrapText: !!c.wrap, vertical: "top", horizontal: c.align || "left" };
      cell.border = CELL_BORDER;
    });
  }

  const buffer = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${fileName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
