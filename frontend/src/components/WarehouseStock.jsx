import { useState } from "react";
import { Popover, Spin, Table, Typography } from "antd";
import dayjs from "dayjs";
import { useWarehouseStock } from "../utils/warehouseStock";

// Stock per warehouse for one SKU: the hover box on order lines
const fmt = (n) => n.toLocaleString();

function StockTable({ stock }) {
  if (!stock) return <Typography.Text type="secondary">No stock info</Typography.Text>;
  const rows = stock.warehouses.filter((w) => w.onHand || w.committed);
  return (
    <div style={{ minWidth: 300 }}>
      <Table
        size="small"
        pagination={false}
        rowKey="id"
        dataSource={rows}
        locale={{ emptyText: "None on hand in any warehouse" }}
        columns={[
          { title: "Warehouse", dataIndex: "name" },
          { title: "On hand", dataIndex: "onHand", align: "right", render: fmt },
          { title: "On orders", dataIndex: "committed", align: "right", render: fmt },
          {
            title: "Available",
            dataIndex: "available",
            align: "right",
            render: (n) => <b style={{ color: n > 0 ? "#389e0d" : n < 0 ? "#cf1322" : undefined }}>{fmt(n)}</b>,
          },
        ]}
      />
      {stock.unassignedCommitted > 0 && (
        <div style={{ marginTop: 6, fontSize: 12, color: "#888" }}>
          + {fmt(stock.unassignedCommitted)} on open orders with no warehouse yet
        </div>
      )}
      <div style={{ marginTop: 8, fontSize: 12 }}>
        <b>Incoming:</b>{" "}
        {stock.incoming.length
          ? stock.incoming.map((r, i) => (
            <div key={i}>
              {fmt(r.quantity)} arriving {dayjs(r.expectedDate).format("MMM D")}
              {r.warehouseName ? ` → ${r.warehouseName}` : ""}
            </div>
          ))
          : <span style={{ color: "#888" }}>none</span>}
        {stock.onHold.map((r, i) => (
          <div key={`h${i}`} style={{ color: "#d46b08" }}>
            {fmt(r.quantity)} on hold{r.warehouseName ? ` (${r.warehouseName})` : ""}, not counted
          </div>
        ))}
      </div>
    </div>
  );
}

// Hover a SKU to see its stock. Pass `stock` when the page already has it, or
// `skus` (the whole order's) so the first hover loads them all in one request.
export function StockPopover({ sku, stock, skus, children }) {
  const [opened, setOpened] = useState(false);
  const fetched = useWarehouseStock(stock === undefined && opened ? (skus?.length ? skus : [sku]) : []);
  const data = stock !== undefined ? stock : fetched[sku];
  const loading = stock === undefined && !(sku in fetched);
  return (
    <Popover
      title={`${sku} — stock by warehouse`}
      mouseEnterDelay={0.3}
      onOpenChange={(o) => o && setOpened(true)}
      content={loading ? <Spin size="small" /> : <StockTable stock={data} />}
    >
      <span style={{ borderBottom: "1px dotted #999", cursor: "help" }}>{children}</span>
    </Popover>
  );
}

