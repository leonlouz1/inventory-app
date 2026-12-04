import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Card, Empty, Image, Input, Select, Space, Spin, Statistic, Table, Tag, Typography, message } from "antd";
import { ArrowLeftOutlined, SettingOutlined, SwapOutlined } from "@ant-design/icons";
import { productsApi, warehousesApi } from "../../api/inventory";
import WarehouseAislesModal from "../../components/WarehouseAislesModal";
import { MoveModal } from "../../components/StockByAisleCard";

const UNASSIGNED_KEY = "unassigned";
const byAisleName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

// One warehouse: /warehouses/:id — every aisle and what's in it, plus Unassigned
export default function WarehousePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [warehouse, setWarehouse] = useState(null); // with aisles, for the set-up window
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState([]); // aisle keys to show; empty = all
  const [hideEmpty, setHideEmpty] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [moving, setMoving] = useState(null); // { product, row }

  const load = useCallback(async () => {
    try {
      const [contents, list] = await Promise.all([warehousesApi.contents(id), warehousesApi.list()]);
      setData(contents);
      setWarehouse(list.find((w) => w.id === Number(id)) || null);
    } catch (err) {
      setError(err.message);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  // Aisles in natural order (A2 before A10), Unassigned last
  const sections = useMemo(() => {
    if (!data) return [];
    return [
      ...[...data.aisles].sort(byAisleName).map((a) => ({ key: String(a.id), name: a.name, items: a.items, units: a.units })),
      { key: UNASSIGNED_KEY, name: "Unassigned", items: data.unassigned.items, units: data.unassigned.units, unassigned: true },
    ];
  }, [data]);

  async function openMove(item) {
    try {
      const rows = await productsApi.aisles(item.productId);
      const row = rows.find((r) => r.warehouseId === Number(id));
      if (!row) return;
      setMoving({ product: { id: item.productId, sku: item.sku }, row });
    } catch (err) {
      message.error(err.message);
    }
  }

  if (error) return <Alert type="error" message="Couldn't load this warehouse" description={error} showIcon />;
  if (!data) return <Spin />;

  const term = search.trim().toLowerCase();
  const matches = (i) => !term || i.sku.toLowerCase().includes(term) || (i.name || "").toLowerCase().includes(term)
    || (i.color || "").toLowerCase().includes(term) || (i.brand || "").toLowerCase().includes(term);
  const shown = sections
    .filter((s) => !only.length || only.includes(s.key))
    .map((s) => ({ ...s, visible: s.items.filter(matches) }))
    .filter((s) => (term || hideEmpty ? s.visible.length > 0 : !(s.unassigned && !s.items.length)));

  const inAisles = data.aisles.reduce((s, a) => s + a.units, 0);
  const total = inAisles + data.unassigned.units;
  const skuCount = new Set(sections.flatMap((s) => s.items.map((i) => i.productId))).size;

  const columns = [
    {
      title: "",
      dataIndex: "imageUrl",
      width: 56,
      render: (url) => (url
        ? <Image src={url} width={40} height={40} style={{ objectFit: "contain" }} preview={false} />
        : <div style={{ width: 40, height: 40, background: "#f5f5f5", borderRadius: 4 }} />),
    },
    { title: "SKU", dataIndex: "sku", width: 110, render: (sku) => <Link to={`/products/${encodeURIComponent(sku)}`}><strong>{sku}</strong></Link> },
    { title: "Product", dataIndex: "name" },
    { title: "Color", dataIndex: "color", render: (v) => v || "—" },
    { title: "Brand", dataIndex: "brand", render: (v) => v || "—" },
    {
      title: "Units",
      dataIndex: "qty",
      align: "right",
      width: 110,
      render: (q, i) => (
        <span>
          <strong>{q.toLocaleString()}</strong>
          {i.casePack ? <span style={{ color: "#888", fontSize: 12 }}> ({Math.round((q / i.casePack) * 10) / 10} cs)</span> : null}
        </span>
      ),
    },
    {
      title: "Picked for orders",
      dataIndex: "picked",
      align: "right",
      width: 140,
      render: (p) => (p ? <Tag color="orange">{p.toLocaleString()}</Tag> : <span style={{ color: "#bbb" }}>—</span>),
    },
    {
      title: "",
      key: "move",
      width: 90,
      render: (_, i) => (data.aisles.length ? <Button size="small" icon={<SwapOutlined />} onClick={() => openMove(i)}>Move</Button> : null),
    },
  ];

  return (
    <>
      <Button type="link" icon={<ArrowLeftOutlined />} style={{ padding: 0, marginBottom: 8 }} onClick={() => navigate("/warehouses")}>
        Warehouses
      </Button>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        <Space align="baseline">
          <Typography.Title level={4} style={{ margin: 0 }}>{data.name}</Typography.Title>
          {data.location && <Typography.Text type="secondary">{data.location}</Typography.Text>}
        </Space>
        <Button icon={<SettingOutlined />} disabled={!warehouse} onClick={() => setSettingUp(true)}>
          {data.aisles.length ? "Edit aisles" : "Set up aisles"}
        </Button>
      </div>

      <Space size={12} wrap style={{ marginBottom: 16 }}>
        <Card size="small"><Statistic title="Units on hand" value={total} /></Card>
        <Card size="small"><Statistic title="In aisles" value={inAisles} /></Card>
        <Card size="small"><Statistic title="Unassigned" value={data.unassigned.units} /></Card>
        <Card size="small"><Statistic title="SKUs" value={skuCount} /></Card>
        <Card size="small"><Statistic title="Aisles" value={data.aisles.length} /></Card>
      </Space>

      {data.aisles.length === 0 && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="No aisles set up yet"
          description="Everything here shows as Unassigned. Set up aisles, then use Move to put stock away."
        />
      )}

      <Space wrap style={{ marginBottom: 16 }}>
        <Input.Search allowClear placeholder="Find a SKU, product, color or brand" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 300 }} />
        <Select
          mode="multiple"
          allowClear
          placeholder="All aisles"
          value={only}
          onChange={setOnly}
          options={sections.map((s) => ({ value: s.key, label: `${s.name} (${s.units.toLocaleString()})` }))}
          maxTagCount="responsive"
          style={{ minWidth: 220 }}
        />
        <Button type={hideEmpty ? "primary" : "default"} onClick={() => setHideEmpty((v) => !v)}>
          {hideEmpty ? "Showing aisles with stock" : "Hide empty aisles"}
        </Button>
      </Space>

      {shown.length === 0 && <Card><Empty description={term ? "Nothing matches that search" : "No stock here yet"} /></Card>}

      {shown.map((s) => (
        <Card
          key={s.key}
          size="small"
          style={{ marginBottom: 12 }}
          title={(
            <Space>
              <span style={{ fontSize: 15 }}>{s.unassigned ? "Unassigned" : `Aisle ${s.name}`}</span>
              <Typography.Text type="secondary" style={{ fontWeight: 400 }}>
                {s.items.length} SKU{s.items.length === 1 ? "" : "s"} · {s.units.toLocaleString()} units
              </Typography.Text>
            </Space>
          )}
        >
          {s.visible.length
            ? <Table size="small" rowKey="productId" columns={columns} dataSource={s.visible} pagination={s.visible.length > 50 ? { pageSize: 50 } : false} scroll={{ x: "max-content" }} />
            : <Typography.Text type="secondary">Empty</Typography.Text>}
        </Card>
      ))}

      {settingUp && warehouse && (
        <WarehouseAislesModal warehouse={warehouse} onClose={() => setSettingUp(false)} onChanged={load} />
      )}
      {moving && (
        <MoveModal
          product={moving.product}
          row={moving.row}
          onClose={() => setMoving(null)}
          onMoved={() => { setMoving(null); load(); }}
        />
      )}
    </>
  );
}
