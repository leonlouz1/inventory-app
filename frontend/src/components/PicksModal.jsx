import { useEffect, useState } from "react";
import { Alert, Button, InputNumber, Modal, Spin, Table, Typography, message } from "antd";
import { ordersApi } from "../api/inventory";
import { picksText } from "../utils/aisles";

const UNASSIGNED = "unassigned";

// Order line cell: where it's picked from; grey when it's only a suggestion
export function PicksCell({ line }) {
  if (!line.warehouseId) return <span style={{ color: "#bbb" }}>Pick a warehouse</span>;
  const text = picksText(line.picks);
  if (!text) return <span style={{ color: "#bbb" }}>—</span>;
  return line.picksSuggested
    ? <Typography.Text type="secondary" title="Suggested from where the stock is. Click to set it.">{text}</Typography.Text>
    : <span>{text}</span>;
}

// Choose which aisle(s) one order line is picked from
export default function PicksModal({ orderId, line, onClose, onSaved }) {
  const [options, setOptions] = useState(null);
  const [qtyBy, setQtyBy] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    ordersApi.pickOptions(orderId, line.id)
      .then((o) => {
        setOptions(o);
        const start = {};
        for (const p of line.picks || []) start[p.aisleId ?? UNASSIGNED] = (start[p.aisleId ?? UNASSIGNED] ?? 0) + p.qty;
        setQtyBy(start);
      })
      .catch((err) => { message.error(err.message); onClose(); });
    // Load once per line; onClose changes on every parent render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, line.id]);

  const total = Object.values(qtyBy).reduce((s, q) => s + (q || 0), 0);
  const left = line.quantity - total;

  async function save(picks) {
    setSaving(true);
    try {
      await ordersApi.savePicks(orderId, line.id, picks);
      onSaved();
    } catch (err) {
      message.error(err.message);
    } finally {
      setSaving(false);
    }
  }

  const rows = options
    ? [
        ...options.aisles.map((a) => ({ key: a.id, name: a.name, qty: a.qty, free: a.free })),
        { key: UNASSIGNED, name: "Unassigned", qty: options.unassigned, free: options.unassignedFree },
      ]
    : [];

  return (
    <Modal
      title={`Pick ${line.sku} (${line.quantity} units) from…`}
      open
      onCancel={onClose}
      width={560}
      footer={[
        <Button key="suggest" disabled={saving} onClick={() => save([])}>Use suggestion</Button>,
        <Button key="cancel" onClick={onClose}>Cancel</Button>,
        <Button
          key="save"
          type="primary"
          loading={saving}
          disabled={left < 0 || total === 0}
          onClick={() => save(Object.entries(qtyBy).filter(([, q]) => q > 0).map(([k, q]) => ({ aisleId: k === UNASSIGNED ? null : Number(k), qty: q })))}
        >
          Save
        </Button>,
      ]}
    >
      {!options ? <Spin /> : (
        <>
          {options.aisles.length === 0 && (
            <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`${line.warehouseName} has no aisles set up yet. Add them on the Warehouses page.`} />
          )}
          <Table
            size="small"
            pagination={false}
            dataSource={rows}
            columns={[
              { title: "Aisle", dataIndex: "name" },
              { title: "In aisle", dataIndex: "qty", align: "right" },
              {
                title: "Free",
                dataIndex: "free",
                align: "right",
                render: (free, r) => <span title={r.qty - free ? `${r.qty - free} picked for other open orders` : null}>{free}</span>,
              },
              {
                title: "Pick",
                key: "pick",
                render: (_, r) => (
                  <InputNumber
                    min={0}
                    precision={0}
                    size="small"
                    value={qtyBy[r.key] ?? null}
                    status={(qtyBy[r.key] ?? 0) > r.free ? "warning" : undefined}
                    onChange={(v) => setQtyBy((prev) => ({ ...prev, [r.key]: v || 0 }))}
                    style={{ width: 90 }}
                  />
                ),
              },
            ]}
          />
          <div style={{ marginTop: 12 }}>
            {left > 0 && <Typography.Text type="secondary">{left} not given an aisle will be picked from Unassigned.</Typography.Text>}
            {left < 0 && <Typography.Text type="danger">That&apos;s {-left} more than the line&apos;s {line.quantity} units.</Typography.Text>}
            {left === 0 && <Typography.Text type="success">All {line.quantity} units placed.</Typography.Text>}
          </div>
        </>
      )}
    </Modal>
  );
}
