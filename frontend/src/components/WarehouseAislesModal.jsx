import { useState } from "react";
import { Button, Empty, Input, Modal, Popconfirm, Space, Tag, Typography, message } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { warehousesApi } from "../api/inventory";
import { parseAisleNames } from "../utils/aisles";

// Set up the aisles of one warehouse: add (one, a list, or a range), rename, remove
export default function WarehouseAislesModal({ warehouse, onClose, onChanged }) {
  const [aisles, setAisles] = useState(warehouse.aisles || []);
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    const names = parseAisleNames(adding);
    if (!names.length) return;
    setBusy(true);
    try {
      setAisles(await warehousesApi.addAisles(warehouse.id, names));
      setAdding("");
      onChanged();
    } catch (err) {
      message.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function rename(aisle, name) {
    const trimmed = name.trim();
    if (!trimmed || trimmed === aisle.name) return;
    try {
      await warehousesApi.renameAisle(warehouse.id, aisle.id, trimmed);
      setAisles((prev) => prev.map((a) => (a.id === aisle.id ? { ...a, name: trimmed } : a)));
      onChanged();
    } catch (err) {
      message.error(err.message);
    }
  }

  async function remove(aisle) {
    try {
      await warehousesApi.deleteAisle(warehouse.id, aisle.id);
      setAisles((prev) => prev.filter((a) => a.id !== aisle.id));
      onChanged();
    } catch (err) {
      message.error(err.message);
    }
  }

  const preview = parseAisleNames(adding);

  return (
    <Modal title={`Aisles in ${warehouse.name}`} open onCancel={onClose} footer={<Button onClick={onClose}>Done</Button>} width={520}>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        Stock that isn&apos;t put in an aisle shows as <strong>Unassigned</strong>. New stock arrives as Unassigned until
        you move it into an aisle from the product page.
      </Typography.Paragraph>
      <Space.Compact style={{ width: "100%", marginBottom: 4 }}>
        <Input
          placeholder="Add aisles, e.g. A3  or  A1-A12  or  1, 2, 5"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onPressEnter={add}
        />
        <Button type="primary" icon={<PlusOutlined />} loading={busy} disabled={!preview.length} onClick={add}>
          Add{preview.length > 1 ? ` ${preview.length}` : ""}
        </Button>
      </Space.Compact>
      {preview.length > 1 && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {preview.slice(0, 8).join(", ")}{preview.length > 8 ? ` … ${preview[preview.length - 1]}` : ""}
        </Typography.Text>
      )}
      <div style={{ marginTop: 16, maxHeight: 360, overflowY: "auto" }}>
        {aisles.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No aisles yet" />}
        {aisles.map((a) => (
          <div key={a.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 0", borderBottom: "1px solid #f5f5f5" }}>
            <Typography.Text editable={{ onChange: (v) => rename(a, v), tooltip: "Rename" }}>{a.name}</Typography.Text>
            <Popconfirm
              title={`Remove aisle ${a.name}?`}
              description="Any units recorded in it go back to Unassigned."
              okText="Remove"
              okButtonProps={{ danger: true }}
              onConfirm={() => remove(a)}
            >
              <Button size="small" type="text" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          </div>
        ))}
      </div>
    </Modal>
  );
}

export function AisleTags({ aisles }) {
  if (!aisles?.length) return <span style={{ color: "#bbb" }}>—</span>;
  const shown = aisles.slice(0, 6);
  return (
    <>
      {shown.map((a) => <Tag key={a.id}>{a.name}</Tag>)}
      {aisles.length > shown.length && <Tag>+{aisles.length - shown.length} more</Tag>}
    </>
  );
}
