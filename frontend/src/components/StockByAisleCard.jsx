import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Card, InputNumber, Modal, Select, Space, Table, Tag, Tooltip, Typography, message } from "antd";
import { SwapOutlined } from "@ant-design/icons";
import { productsApi } from "../api/inventory";

const UNASSIGNED = "unassigned";

// Product page: on hand per warehouse, split by aisle. Units not in an aisle
// are "Unassigned". Move units between aisles (on hand doesn't change).
export default function StockByAisleCard({ product, warehouses, refreshKey, onMoved }) {
  const [rows, setRows] = useState(null);
  const [moving, setMoving] = useState(null); // warehouse row being moved in

  const load = useCallback(() => productsApi.aisles(product.id).then(setRows).catch(() => setRows([])), [product.id]);
  useEffect(() => { load(); }, [load, refreshKey]);

  // Warehouses with no aisles and no stock still show, like before
  const byId = new Map((rows || []).map((r) => [r.warehouseId, r]));
  const data = warehouses.map((w) => byId.get(w.id) || {
    warehouseId: w.id, warehouseName: w.name, onHand: product.stockByWarehouse?.[w.id] ?? 0, aisles: [], unassigned: 0, unassignedPicked: 0,
  });

  return (
    <Card
      size="small"
      title="Stock by warehouse and aisle"
      extra={<Link to="/warehouses" style={{ fontSize: 12 }}>Set up aisles</Link>}
      style={{ marginBottom: 16 }}
    >
      <Table
        size="small"
        rowKey="warehouseId"
        pagination={false}
        loading={rows === null}
        dataSource={data}
        columns={[
          { title: "Warehouse", dataIndex: "warehouseName" },
          { title: "On hand", dataIndex: "onHand", align: "right", render: (v) => v.toLocaleString() },
          {
            title: "Where",
            key: "where",
            render: (_, r) => {
              const places = r.aisles.filter((a) => a.qty > 0);
              if (!places.length && !r.unassigned) return <span style={{ color: "#bbb" }}>—</span>;
              return (
                <Space size={[4, 4]} wrap>
                  {places.map((a) => (
                    <Tooltip key={a.id} title={a.picked ? `${a.picked} picked for open orders` : null}>
                      <Tag color="blue">{a.name}: {a.qty.toLocaleString()}{a.picked ? ` (${a.picked} picked)` : ""}</Tag>
                    </Tooltip>
                  ))}
                  {r.unassigned > 0 && (
                    <Tag>Unassigned: {r.unassigned.toLocaleString()}{r.unassignedPicked ? ` (${r.unassignedPicked} picked)` : ""}</Tag>
                  )}
                </Space>
              );
            },
          },
          {
            title: "",
            key: "move",
            render: (_, r) => (r.aisles.length > 0 && r.onHand > 0
              ? <Button size="small" icon={<SwapOutlined />} onClick={() => setMoving(r)}>Move</Button>
              : null),
          },
        ]}
      />
      {moving && (
        <MoveModal
          product={product}
          row={moving}
          onClose={() => setMoving(null)}
          onMoved={() => { setMoving(null); load(); onMoved?.(); }}
        />
      )}
    </Card>
  );
}

export function MoveModal({ product, row, onClose, onMoved }) {
  const places = [
    { value: UNASSIGNED, label: `Unassigned (${row.unassigned})`, qty: row.unassigned },
    ...row.aisles.map((a) => ({ value: a.id, label: `${a.name} (${a.qty})`, qty: a.qty })),
  ];
  const firstWithStock = places.find((p) => p.qty > 0)?.value ?? UNASSIGNED;
  const [from, setFrom] = useState(firstWithStock);
  const [to, setTo] = useState(places.find((p) => p.value !== firstWithStock && p.value !== UNASSIGNED)?.value ?? null);
  const fromQty = places.find((p) => p.value === from)?.qty ?? 0;
  const [qty, setQty] = useState(fromQty || null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await productsApi.moveAisle(product.id, {
        warehouseId: row.warehouseId,
        fromAisleId: from === UNASSIGNED ? null : from,
        toAisleId: to === UNASSIGNED ? null : to,
        qty,
      });
      message.success("Moved");
      onMoved();
    } catch (err) {
      message.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`Move ${product.sku} in ${row.warehouseName}`}
      open
      onCancel={onClose}
      onOk={save}
      okText="Move"
      confirmLoading={saving}
      okButtonProps={{ disabled: !qty || qty > fromQty || to == null || from === to }}
    >
      <Typography.Paragraph type="secondary">Moving between aisles doesn&apos;t change the on-hand total.</Typography.Paragraph>
      <Space direction="vertical" style={{ width: "100%" }}>
        <div>
          <div style={{ fontSize: 12, color: "#8c8c8c" }}>From</div>
          <Select
            style={{ width: "100%" }}
            value={from}
            onChange={(v) => { setFrom(v); setQty(places.find((p) => p.value === v)?.qty || null); }}
            options={places.map((p) => ({ ...p, disabled: p.qty <= 0 }))}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, color: "#8c8c8c" }}>To</div>
          <Select
            style={{ width: "100%" }}
            value={to}
            placeholder="Pick an aisle"
            onChange={setTo}
            options={places.filter((p) => p.value !== from).map(({ value, label }) => ({ value, label }))}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, color: "#8c8c8c" }}>Units</div>
          <InputNumber min={1} max={fromQty} precision={0} value={qty} onChange={setQty} style={{ width: 160 }} />
          <Button type="link" size="small" onClick={() => setQty(fromQty)}>All {fromQty}</Button>
        </div>
      </Space>
    </Modal>
  );
}
