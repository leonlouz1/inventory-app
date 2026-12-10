import { useEffect, useMemo, useState } from "react";
import { Modal, Select, InputNumber, Input, Table, Space, Typography, Button, message } from "antd";
import { SwapOutlined } from "@ant-design/icons";
import { warehousesApi } from "../api/inventory";

// Move stock from one warehouse to another: pick the two warehouses, tick the
// SKUs to move (or all of them) and how many of each. Defaults to everything
// on hand. One SKU or hundreds, it all moves in one go and is logged as
// Transfer out / Transfer in on each product's stock history.
export default function WarehouseTransferModal({ open, onClose, onTransferred, products, warehouses }) {
  const [fromId, setFromId] = useState(null);
  const [toId, setToId] = useState(null);
  const [selected, setSelected] = useState([]);
  const [qty, setQty] = useState({});
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setFromId(null);
      setToId(null);
      setSelected([]);
      setQty({});
      setSearch("");
    }
  }, [open]);

  // Every SKU with stock in the "from" warehouse
  const rows = useMemo(() => {
    if (!fromId) return [];
    return (products || [])
      .map((p) => ({
        sku: p.sku,
        name: p.name,
        brand: p.brand,
        onHand: p.stockByWarehouse?.[fromId] ?? 0,
      }))
      .filter((r) => r.onHand > 0)
      .sort((a, b) => a.sku.localeCompare(b.sku));
  }, [products, fromId]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => r.sku.toLowerCase().includes(q) || (r.name || "").toLowerCase().includes(q) || (r.brand || "").toLowerCase().includes(q));
  }, [rows, search]);

  const qtyFor = (r) => qty[r.sku] ?? r.onHand;
  const chosen = rows.filter((r) => selected.includes(r.sku) && qtyFor(r) > 0);
  const totalUnits = chosen.reduce((sum, r) => sum + qtyFor(r), 0);
  const fromName = warehouses.find((w) => w.id === fromId)?.name;
  const toName = warehouses.find((w) => w.id === toId)?.name;

  function pickFrom(id) {
    setFromId(id);
    if (toId === id) setToId(null);
    setSelected([]);
    setQty({});
  }

  function handleOk() {
    if (!fromId || !toId) return message.warning("Pick both warehouses");
    if (!chosen.length) return message.warning("Tick at least one SKU to move");
    Modal.confirm({
      title: `Move ${totalUnits.toLocaleString()} units?`,
      content: `${chosen.length} SKU${chosen.length !== 1 ? "s" : ""} from ${fromName} to ${toName}.`,
      okText: "Move stock",
      onOk: async () => {
        setSaving(true);
        try {
          const res = await warehousesApi.transferBulk({
            fromWarehouseId: fromId,
            toWarehouseId: toId,
            items: chosen.map((r) => ({ sku: r.sku, quantity: qtyFor(r) })),
          });
          message.success(res?.message || "Stock moved");
          onClose();
          onTransferred();
        } catch (err) {
          message.error(`Transfer failed: ${err.message}`);
        } finally {
          setSaving(false);
        }
      },
    });
  }

  const columns = [
    { title: "SKU", dataIndex: "sku", width: 150 },
    { title: "Product", dataIndex: "name", ellipsis: true },
    { title: "Brand", dataIndex: "brand", width: 120, ellipsis: true },
    { title: `In ${fromName ?? "warehouse"}`, dataIndex: "onHand", width: 110, align: "right" },
    {
      title: "Move",
      width: 120,
      render: (_, r) => (
        <InputNumber
          size="small"
          min={0}
          max={r.onHand}
          precision={0}
          value={qtyFor(r)}
          disabled={!selected.includes(r.sku)}
          onChange={(v) => setQty((q) => ({ ...q, [r.sku]: Math.min(r.onHand, Math.max(0, v ?? 0)) }))}
          style={{ width: "100%" }}
        />
      ),
    },
  ];

  return (
    <Modal
      title="Transfer Stock"
      open={open}
      onCancel={onClose}
      onOk={handleOk}
      okText={chosen.length ? `Move ${totalUnits.toLocaleString()} units` : "Transfer"}
      okButtonProps={{ disabled: !fromId || !toId || !chosen.length, loading: saving }}
      width={860}
      destroyOnHidden
    >
      <Space style={{ marginBottom: 12 }} wrap align="center">
        <Select
          placeholder="From warehouse"
          style={{ width: 220 }}
          value={fromId}
          onChange={pickFrom}
          options={warehouses.map((w) => ({ value: w.id, label: w.name }))}
        />
        <SwapOutlined />
        <Select
          placeholder="To warehouse"
          style={{ width: 220 }}
          value={toId}
          onChange={setToId}
          disabled={!fromId}
          options={warehouses.filter((w) => w.id !== fromId).map((w) => ({ value: w.id, label: w.name }))}
        />
      </Space>

      {fromId && (
        <>
          <Space style={{ marginBottom: 8, width: "100%", justifyContent: "space-between" }} wrap>
            <Input.Search
              placeholder="Search SKU, name or brand"
              allowClear
              style={{ width: 260 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Space>
              <Button size="small" onClick={() => setSelected([...new Set([...selected, ...visible.map((r) => r.sku)])])}>
                Select all{search ? " shown" : ""} ({visible.length})
              </Button>
              <Button size="small" onClick={() => setSelected([])} disabled={!selected.length}>
                Clear
              </Button>
            </Space>
          </Space>
          <Table
            size="small"
            rowKey="sku"
            dataSource={visible}
            columns={columns}
            pagination={{ pageSize: 50, showSizeChanger: false, hideOnSinglePage: true }}
            scroll={{ y: 380 }}
            rowSelection={{
              selectedRowKeys: selected,
              preserveSelectedRowKeys: true,
              onChange: (keys) => setSelected(keys),
            }}
            locale={{ emptyText: `No stock in ${fromName}` }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {chosen.length
              ? `${chosen.length} SKU${chosen.length !== 1 ? "s" : ""}, ${totalUnits.toLocaleString()} units ticked. Quantities start at everything on hand; lower any you only moved part of. Units arrive in ${toName ?? "the new warehouse"} as Unassigned (no aisle).`
              : `${rows.length} SKU${rows.length !== 1 ? "s" : ""} in ${fromName}. Tick the ones you moved.`}
          </Typography.Text>
        </>
      )}
    </Modal>
  );
}
