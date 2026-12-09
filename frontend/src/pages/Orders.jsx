import { useEffect, useState, useCallback, useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import dayjs from "dayjs";
import { Table, Button, Tag, Spin, Alert, Popconfirm, message, Typography, Space, Select, Modal, Input, DatePicker, Upload, Collapse } from "antd";
import { PlusOutlined, DeleteOutlined, EditOutlined, UploadOutlined, FileExcelOutlined, TruckOutlined, MailOutlined, DownloadOutlined, ScissorOutlined, FileSearchOutlined } from "@ant-design/icons";
import { ordersApi, productsApi, warehousesApi, restocksApi, shipmentsApi, skuGroupsApi } from "../api/inventory";
import { StockPopover } from "../components/WarehouseStock";
import { invalidateWarehouseStock } from "../utils/warehouseStock";
import NewOrderModal from "../components/NewOrderModal";
import EmailOrderModal from "../components/EmailOrderModal";
import SplitOrderModal from "../components/SplitOrderModal";
import ProjectionTag from "../components/ProjectionTag";
import CancelDateTag from "../components/CancelDateTag";
import EditOrderLineModal from "../components/EditOrderLineModal";
import AddOrderLineModal from "../components/AddOrderLineModal";
import BulkImportOrdersModal from "../components/BulkImportOrdersModal";
import { ORDER_STATUSES, ORDER_STATUS_LABELS, ORDER_STATUS_COLORS } from "../constants/orderStatuses";
import { downloadPackingList } from "../utils/packingList";
import { showShadowMessages } from "../utils/shadowMessages";

const STATUS_OPTIONS = ORDER_STATUSES.map((s) => ({ value: s, label: ORDER_STATUS_LABELS[s] }));

// The Orders page is split into collapsible sections by status, in workflow order.
// Finished orders (Shipped, Cancelled) start collapsed.
const ORDER_SECTIONS = [
  { key: "confirmed", statuses: ["CONFIRMED"], hint: "Waiting to be routed" },
  { key: "routing", statuses: ["ROUTED", "ALLOCATED"], hint: "In routing / allocated at the warehouse" },
  { key: "draft", statuses: ["DRAFT"], hint: "Not confirmed yet" },
  { key: "shipped", statuses: ["SHIPPED"], hint: "Already shipped" },
  { key: "cancelled", statuses: ["CANCELLED"], hint: "Cancelled orders" },
];
const DEFAULT_OPEN_SECTIONS = ["confirmed", "routing", "draft"];

function OrderNotes({ order, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(order.notes || "");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await ordersApi.updateNotes(order.id, value || null);
      onSaved(value || null);
      setEditing(false);
    } catch (err) {
      message.error(`Failed to save notes: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "flex-start" }}>
        <Input.TextArea
          autoFocus
          rows={2}
          style={{ maxWidth: 500 }}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Add notes…"
        />
        <Button type="primary" size="small" loading={saving} onClick={save}>Save</Button>
        <Button size="small" onClick={() => { setValue(order.notes || ""); setEditing(false); }}>Cancel</Button>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 10, display: "flex", alignItems: "flex-start", gap: 6 }}>
      <Typography.Text type="secondary" style={{ fontSize: 13 }}>Notes:</Typography.Text>
      {order.notes ? (
        <Typography.Text style={{ fontSize: 13 }}>{order.notes}</Typography.Text>
      ) : (
        <Typography.Text type="secondary" style={{ fontSize: 13, fontStyle: "italic" }}>None</Typography.Text>
      )}
      <Button
        type="link"
        size="small"
        icon={<EditOutlined />}
        style={{ padding: "0 4px", height: "auto", lineHeight: 1 }}
        onClick={() => { setValue(order.notes || ""); setEditing(true); }}
      />
    </div>
  );
}

function OrderCustomer({ order, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(order.customer || "");
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!value.trim()) return;
    setSaving(true);
    try {
      await ordersApi.updateCustomer(order.id, value.trim());
      onSaved(value.trim());
      setEditing(false);
    } catch (err) {
      message.error(`Failed to save customer: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
        <Input
          autoFocus
          style={{ maxWidth: 240 }}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Customer name…"
          onPressEnter={save}
        />
        <Button type="primary" size="small" loading={saving} onClick={save}>Save</Button>
        <Button size="small" onClick={() => { setValue(order.customer || ""); setEditing(false); }}>Cancel</Button>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6 }}>
      <Typography.Text type="secondary" style={{ fontSize: 13 }}>Customer:</Typography.Text>
      <Typography.Text style={{ fontSize: 13 }}>{order.customer}</Typography.Text>
      <Button
        type="link"
        size="small"
        icon={<EditOutlined />}
        style={{ padding: "0 4px", height: "auto", lineHeight: 1 }}
        onClick={() => { setValue(order.customer || ""); setEditing(true); }}
      />
    </div>
  );
}

function OrderCustomerPo({ order, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(order.customerPo || "");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await ordersApi.updateCustomerPo(order.id, value || null);
      onSaved(value || null);
      setEditing(false);
    } catch (err) {
      message.error(`Failed to save PO#: ${err.message}`);
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
        <Input
          autoFocus
          style={{ maxWidth: 200 }}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Enter PO #…"
          onPressEnter={save}
        />
        <Button type="primary" size="small" loading={saving} onClick={save}>Save</Button>
        <Button size="small" onClick={() => { setValue(order.customerPo || ""); setEditing(false); }}>Cancel</Button>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 6, display: "flex", alignItems: "center", gap: 6 }}>
      <Typography.Text type="secondary" style={{ fontSize: 13 }}>PO #:</Typography.Text>
      {order.customerPo ? (
        <Typography.Text style={{ fontSize: 13 }}>{order.customerPo}</Typography.Text>
      ) : (
        <Typography.Text type="secondary" style={{ fontSize: 13, fontStyle: "italic" }}>None</Typography.Text>
      )}
      <Button
        type="link"
        size="small"
        icon={<EditOutlined />}
        style={{ padding: "0 4px", height: "auto", lineHeight: 1 }}
        onClick={() => { setValue(order.customerPo || ""); setEditing(true); }}
      />
    </div>
  );
}

export default function Orders() {
  const [orders, setOrders] = useState([]);
  const [restocks, setRestocks] = useState([]);
  const [shipments, setShipments] = useState([]);
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [poFile, setPoFile] = useState(null); // New Order from PO
  const [importOpen, setImportOpen] = useState(false);
  const [editingLine, setEditingLine] = useState(null); // { orderId, line }
  const [addingLineToOrder, setAddingLineToOrder] = useState(null); // order
  const [alertOrder, setAlertOrder] = useState(null);
  const [emailOrder, setEmailOrder] = useState(null);
  const [splitOrder, setSplitOrder] = useState(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const highlightId = searchParams.get("highlight") ? Number(searchParams.get("highlight")) : null;
  const [expandedRowKeys, setExpandedRowKeys] = useState(highlightId ? [highlightId] : []);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState([]);
  const [customerFilter, setCustomerFilter] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState(null);
  const [swapTarget, setSwapTarget] = useState(null); // { orderId, line, groupSkus }
  const [swapLoading, setSwapLoading] = useState(false);
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [openSections, setOpenSections] = useState(DEFAULT_OPEN_SECTIONS);
  const [bulkStatusLoading, setBulkStatusLoading] = useState(false);
  const [bulkWarehouseLoading, setBulkWarehouseLoading] = useState(false);

  const restocksByOrderId = useMemo(() => {
    const map = new Map();
    for (const r of restocks) {
      if (!r.linkedOrderId) continue;
      if (!map.has(r.linkedOrderId)) map.set(r.linkedOrderId, []);
      map.get(r.linkedOrderId).push(r);
    }
    return map;
  }, [restocks]);

  const customerOptions = useMemo(() => {
    const names = [...new Set(orders.map((o) => o.customer))].sort();
    return names.map((n) => ({ value: n, label: n }));
  }, [orders]);

  const categoryOptions = useMemo(() => {
    const cats = new Set();
    for (const o of orders) for (const l of o.lines) if (l.category) cats.add(l.category);
    return [...cats].sort().map((c) => ({ value: c, label: c }));
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const term = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusFilter.length > 0 && !statusFilter.includes(o.status)) return false;
      if (customerFilter && o.customer !== customerFilter) return false;
      // Product category (Neck Pillows, Towels, ...) of any line on the order
      if (categoryFilter && !o.lines.some((l) => l.category === categoryFilter)) return false;
      if (!term) return true;
      return (
        o.orderNumber.toLowerCase().includes(term) ||
        o.customer.toLowerCase().includes(term) ||
        (o.customerPo || "").toLowerCase().includes(term)
      );
    });
  }, [orders, search, statusFilter, customerFilter, categoryFilter]);

  function exportOrdersCsv() {
    const rows = [];
    for (const order of filteredOrders) {
      const kinds = new Set(order.documentKinds || []);
      // Files on the order: the PO always; the signed BOL once it has shipped
      const files = {
        "PO Uploaded": kinds.has("PO") || kinds.has("REVISED_PO") ? "Yes" : "No",
        "Signed BOL Uploaded": order.status === "SHIPPED" ? (kinds.has("SIGNED_BOL") ? "Yes" : "No") : "",
      };
      if (!order.lines || order.lines.length === 0) {
        rows.push({
          "Order #": order.orderNumber,
          "Customer PO #": order.customerPo || "",
          "Cancel Date": order.cancelDate || "",
          Customer: order.customer,
          Status: order.status,
          SKU: "",
          "Product Name": "",
          Brand: "",
          Qty: "",
          "Ship Date": "",
          Warehouse: "",
          ...files,
        });
      } else {
        for (const line of order.lines) {
          rows.push({
            "Order #": order.orderNumber,
            "Customer PO #": order.customerPo || "",
            "Cancel Date": order.cancelDate || "",
            Customer: order.customer,
            Status: order.status,
            SKU: line.sku,
            "Product Name": line.productName,
            Brand: line.brand || "",
            Qty: line.quantity,
            "Ship Date": line.shipDate,
            Warehouse: line.warehouseName || "Unassigned",
            ...files,
          });
        }
      }
    }
    const headers = Object.keys(rows[0] || {});
    const csv = [
      headers.join(","),
      ...rows.map((r) => headers.map((h) => JSON.stringify(r[h] ?? "")).join(",")),
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `orders_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const loadOrders = useCallback(() => {
    invalidateWarehouseStock();
    setLoading(true);
    return ordersApi
      .list()
      .then((data) => {
        setOrders(data);
        setError(null);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadOrders();
    Promise.all([productsApi.list(), warehousesApi.list(), restocksApi.list(), shipmentsApi.list()]).then(([p, w, r, s]) => {
      setProducts(p);
      setWarehouses(w);
      setRestocks(r);
      setShipments(s);
    });
  }, [loadOrders]);

  useEffect(() => {
    if (!highlightId || orders.length === 0) return;
    setExpandedRowKeys((prev) => (prev.includes(highlightId) ? prev : [...prev, highlightId]));
    // Open the section the order is in (Shipped/Cancelled start collapsed), then scroll to it
    const status = orders.find((o) => o.id === highlightId)?.status;
    const section = ORDER_SECTIONS.find((sec) => sec.statuses.includes(status));
    if (section) setOpenSections((prev) => (prev.includes(section.key) ? prev : [...prev, section.key]));
    setTimeout(() => {
      const row = document.getElementById(`order-row-${highlightId}`);
      if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 300);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightId, orders.length]);

  async function handleDelete(orderId) {
    try {
      await ordersApi.delete(orderId);
      message.success("Order deleted");
      loadOrders();
    } catch (err) {
      message.error(`Failed to delete order: ${err.message}`);
    }
  }

  // Shadow-SKU lines are put on whichever SKU's boxes will ship (old stock
  // first) right before the slip, so it always matches the warehouse.
  async function downloadOrderPackingList(order) {
    try {
      const { changes, messages } = await ordersApi.assignShadows([order.id]);
      showShadowMessages(messages);
      const fresh = changes.length ? await ordersApi.get(order.id) : order;
      await downloadPackingList(fresh);
      if (changes.length) loadOrders();
    } catch (err) {
      message.error(`Couldn't make packing list: ${err.message}`);
    }
  }

  async function applyStatusChange(order, newStatus) {
    try {
      const result = await ordersApi.updateStatus(order.id, newStatus);
      showShadowMessages(result?.shadowMessages);
      message.success(`${order.orderNumber} marked ${ORDER_STATUS_LABELS[newStatus]}`);
      loadOrders();
    } catch (err) {
      message.error(`Failed to update status: ${err.message}`);
    }
  }

  const [shipDateModal, setShipDateModal] = useState(null); // { order, newStatus, date }

  function handleStatusChange(order, newStatus) {
    const crossesShippedBoundary = order.status === "SHIPPED" || newStatus === "SHIPPED";
    if (!crossesShippedBoundary) {
      applyStatusChange(order, newStatus);
      return;
    }

    const goingToShipped = newStatus === "SHIPPED";
    if (goingToShipped) {
      setShipDateModal({ order, newStatus, date: dayjs().format("YYYY-MM-DD") });
    } else {
      Modal.confirm({
        title: "Move off Shipped?",
        content: "This will restore each line's quantity back to on-hand stock, undoing the deduction made when it was marked Shipped.",
        okText: "Confirm",
        cancelText: "Cancel",
        onOk: () => applyStatusChange(order, newStatus),
      });
    }
  }

  async function confirmShipDate() {
    const { order, newStatus, date } = shipDateModal;
    setShipDateModal(null);
    await applyStatusChange(order, newStatus);
    if (date) {
      try {
        await ordersApi.updateShippedAt(order.id, date);
        loadOrders();
      } catch (err) {
        message.error(`Failed to set ship date: ${err.message}`);
      }
    }
  }

  const sortString = (key) => (a, b) => (a[key] || "").localeCompare(b[key] || "");
  const sortNumber = (key) => (a, b) => (a[key] ?? 0) - (b[key] ?? 0);

  const columns = [
    {
      title: "Order #",
      dataIndex: "orderNumber",
      sorter: sortString("orderNumber"),
      render: (n, order) => <Link to={`/orders/${order.id}`} onClick={(e) => e.stopPropagation()}>{n}</Link>,
    },
    {
      title: "Customer",
      dataIndex: "customer",
      sorter: sortString("customer"),
      render: (customer) => <Link to={`/customers?name=${encodeURIComponent(customer)}`}>{customer}</Link>,
    },
    {
      title: "Customer PO #",
      dataIndex: "customerPo",
      render: (v) => v || "—",
      sorter: sortString("customerPo"),
    },
    {
      title: "Cancel Date",
      dataIndex: "cancelDate",
      sorter: (a, b) => (a.cancelDate || "9999").localeCompare(b.cancelDate || "9999"),
      render: (_, order) => <CancelDateTag order={order} />,
    },
    { title: "Order Date", dataIndex: "orderDate", sorter: sortString("orderDate") },
    { title: "# Lines", dataIndex: "lineCount", sorter: sortNumber("lineCount") },
    { title: "Earliest Ship Date", dataIndex: "earliestShipDate", sorter: sortString("earliestShipDate") },
    { title: "Latest Ship Date", dataIndex: "latestShipDate", sorter: sortString("latestShipDate") },
    {
      title: "Order Status",
      dataIndex: "status",
      sorter: sortString("status"),
      render: (status, order) => (
        <Select
          size="small"
          value={status}
          options={STATUS_OPTIONS}
          style={{ width: 130 }}
          onChange={(newStatus) => handleStatusChange(order, newStatus)}
          variant="filled"
          popupMatchSelectWidth={false}
          labelRender={() => <Tag color={ORDER_STATUS_COLORS[status]}>{ORDER_STATUS_LABELS[status]}</Tag>}
        />
      ),
    },
    {
      title: "Alerts",
      dataIndex: "alertStatus",
      render: (status, order) =>
        status === "OK" ? (
          <Tag color="green">{status}</Tag>
        ) : (
          <Tag color="red" style={{ cursor: "pointer" }} onClick={() => setAlertOrder(order)}>
            {status}
          </Tag>
        ),
      sorter: sortString("alertStatus"),
    },
    {
      title: "",
      key: "actions",
      render: (_, order) => (
        <>
          <Button
            icon={<FileExcelOutlined />}
            type="text"
            title="Download packing list"
            onClick={(e) => {
              e.stopPropagation();
              downloadOrderPackingList(order);
            }}
          />
          <Button
            icon={<MailOutlined />}
            type="text"
            title="Send email"
            onClick={(e) => { e.stopPropagation(); setEmailOrder(order); }}
          />
          {order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
            <Button
              icon={<ScissorOutlined />}
              type="text"
              title="Split into two orders"
              onClick={(e) => { e.stopPropagation(); setSplitOrder(order); }}
            />
          )}
          <Popconfirm title="Delete this order?" onConfirm={() => handleDelete(order.id)}>
            <Button icon={<DeleteOutlined />} danger type="text" />
          </Popconfirm>
        </>
      ),
    },
  ];

  const renderOrdersTable = (sectionOrders) => (
    <Table
      columns={columns}
      dataSource={sectionOrders}
      rowKey="id"
      size="small"
      rowSelection={{
        selectedRowKeys: selectedOrderIds.filter((id) => sectionOrders.some((o) => o.id === id)),
        // Selections are kept per section, so picking here doesn't clear other sections
        onChange: (keys) => setSelectedOrderIds((prev) => [
          ...prev.filter((id) => !sectionOrders.some((o) => o.id === id)),
          ...keys,
        ]),
      }}
      pagination={{ defaultPageSize: 15, hideOnSinglePage: true, showSizeChanger: true, pageSizeOptions: ["10", "20", "50", "100"] }}
      locale={{ emptyText: "No orders here" }}
      onRow={(order) => ({ id: `order-row-${order.id}` })}
      expandable={{
        expandedRowKeys,
        onExpandedRowsChange: setExpandedRowKeys,
        expandedRowRender: (order) => {
          const lineColumns = [
            {
              title: "SKU",
              dataIndex: "sku",
              render: (sku, line) => (
                <>
                  <StockPopover sku={sku} skus={order.lines.map((l) => l.sku)}>
                    <Link to={`/products/${encodeURIComponent(sku)}`} onClick={(e) => e.stopPropagation()}>
                      {sku}
                    </Link>
                  </StockPopover>
                  {line.shadowOf && <Tag color="purple" style={{ marginLeft: 6 }}>shadow of {line.shadowOf}</Tag>}
                </>
              ),
            },
            { title: "Product", dataIndex: "productName" },
            { title: "Warehouse", dataIndex: "warehouseName", render: (v) => v || "Unassigned" },
            {
              title: "Qty",
              dataIndex: "quantity",
              render: (qty, line) => {
                const cases = line.casePack ? (qty / line.casePack).toFixed(1).replace(/\.0$/, "") : null;
                return cases ? <span>{qty} <span style={{ color: "#888", fontSize: 12 }}>({cases} cs)</span></span> : qty;
              },
            },
            { title: "Ship Date", dataIndex: "shipDate" },
            {
              title: "Container #",
              dataIndex: "containerNumber",
              render: (val, line) => (
                <Input
                  size="small"
                  defaultValue={val || ""}
                  placeholder="—"
                  style={{ width: 120 }}
                  onBlur={async (e) => {
                    const newVal = e.target.value.trim() || null;
                    if (newVal === (val || null)) return;
                    try {
                      await ordersApi.updateLineContainer(order.id, line.id, newVal);
                      setOrders((prev) => prev.map((o) =>
                        o.id === order.id
                          ? { ...o, lines: o.lines.map((l) => l.id === line.id ? { ...l, containerNumber: newVal } : l) }
                          : o
                      ));
                    } catch (err) {
                      message.error(`Failed to save container #: ${err.message}`);
                    }
                  }}
                  onPressEnter={(e) => e.target.blur()}
                />
              ),
            },
            {
              title: "Carton Marking",
              dataIndex: "cartonMarking",
              render: (val, line) => (
                <Input
                  size="small"
                  defaultValue={val || ""}
                  placeholder="—"
                  style={{ width: 140 }}
                  onBlur={async (e) => {
                    const newVal = e.target.value.trim() || null;
                    if (newVal === (val || null)) return;
                    try {
                      await ordersApi.updateLineCartonMarking(order.id, line.id, newVal);
                      setOrders((prev) => prev.map((o) =>
                        o.id === order.id
                          ? { ...o, lines: o.lines.map((l) => l.id === line.id ? { ...l, cartonMarking: newVal } : l) }
                          : o
                      ));
                    } catch (err) {
                      message.error(`Failed to save carton marking: ${err.message}`);
                    }
                  }}
                  onPressEnter={(e) => e.target.blur()}
                />
              ),
            },
            { title: "Projection", dataIndex: "projection", render: (p) => <ProjectionTag projection={p} /> },
            {
              title: "",
              key: "actions",
              render: (_, line) => (
                <Space>
                  {line.shadowOf && order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
                    <Popconfirm
                      title={`Switch this line to ${line.shadowOf}?`}
                      description="Use this when the warehouse is shipping new-barcode boxes for this line."
                      okText="Switch"
                      onConfirm={async () => {
                        const parent = products.find((p) => p.sku === line.shadowOf);
                        if (!parent) return message.error(`${line.shadowOf} not found`);
                        try {
                          await skuGroupsApi.swapLine(order.id, line.id, parent.id);
                          message.success(`Switched to ${line.shadowOf}`);
                          loadOrders();
                        } catch (err) {
                          message.error(err.message);
                        }
                      }}
                    >
                      <Button size="small">Switch to {line.shadowOf}</Button>
                    </Popconfirm>
                  )}
                  {line.groupId && order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
                    <Button
                      size="small"
                      onClick={async () => {
                        const groups = await skuGroupsApi.list();
                        const group = groups.find((g) => g.id === line.groupId);
                        setSwapTarget({ orderId: order.id, line, groupSkus: group?.skus || [] });
                      }}
                    >
                      Swap SKU
                    </Button>
                  )}
                  <Button
                    icon={<EditOutlined />}
                    type="text"
                    onClick={() => setEditingLine({ orderId: order.id, orderStatus: order.status, line })}
                  />
                  {order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
                    <Popconfirm
                      title="Remove this line?"
                      onConfirm={async () => {
                        try {
                          await ordersApi.deleteLine(order.id, line.id);
                          loadOrders();
                        } catch (err) {
                          message.error(err.message);
                        }
                      }}
                      okText="Remove"
                      okButtonProps={{ danger: true }}
                    >
                      <Button icon={<DeleteOutlined />} type="text" danger size="small" />
                    </Popconfirm>
                  )}
                </Space>
              ),
            },
          ];
          const linkedRestocks = restocksByOrderId.get(order.id) || [];
          return (
            <>
              <Table columns={lineColumns} dataSource={order.lines} rowKey="id" pagination={false} size="small" />
              <Space style={{ marginTop: 8 }}>
                {order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
                  <Button
                    icon={<PlusOutlined />}
                    size="small"
                    onClick={() => setAddingLineToOrder(order)}
                  >
                    Add SKU
                  </Button>
                )}
                {order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
                  <Select
                    size="small"
                    placeholder="Assign all to warehouse"
                    style={{ minWidth: 180 }}
                    allowClear
                    options={warehouses.map((w) => ({ value: w.id, label: w.name }))}
                    onChange={async (warehouseId) => {
                      try {
                        await ordersApi.assignWarehouse(order.id, warehouseId ?? null);
                        message.success("All lines assigned");
                        loadOrders();
                      } catch (err) {
                        message.error(err.message);
                      }
                    }}
                  />
                )}
                {order.status !== "SHIPPED" && order.status !== "CANCELLED" && (
                  <Select
                    size="small"
                    placeholder={<><TruckOutlined /> Add to shipment</>}
                    style={{ minWidth: 180 }}
                    value={order.shipmentId || undefined}
                    options={shipments
                      .filter((s) => s.status !== "DELIVERED")
                      .map((s) => ({ value: s.id, label: `${s.shipmentNumber} · ${dayjs(s.pickupDate).format("MMM D")}` }))}
                    onChange={async (shipmentId) => {
                      if (order.status === "ROUTED") {
                        const current = shipments.find((s) => s.id === order.shipmentId)?.shipmentNumber;
                        const ok = await new Promise((resolve) => Modal.confirm({
                          title: "This order is already routed",
                          content: current
                            ? `${order.orderNumber} is on ${current}. Move it to this shipment?`
                            : `${order.orderNumber} is already routed. Add it to this shipment anyway?`,
                          okText: "Add anyway",
                          onOk: () => resolve(true),
                          onCancel: () => resolve(false),
                        }));
                        if (!ok) return;
                      }
                      try {
                        await shipmentsApi.addOrder(shipmentId, order.id);
                        message.success(`Added to shipment`);
                        loadOrders();
                        const [, , , s] = await Promise.all([productsApi.list(), warehousesApi.list(), restocksApi.list(), shipmentsApi.list()]);
                        setShipments(s);
                      } catch (err) {
                        message.error(err.message);
                      }
                    }}
                    allowClear
                    onClear={async () => {
                      if (!order.shipmentId) return;
                      try {
                        await shipmentsApi.removeOrder(order.shipmentId, order.id);
                        message.success("Removed from shipment");
                        loadOrders();
                        shipmentsApi.list().then(setShipments);
                      } catch (err) {
                        message.error(err.message);
                      }
                    }}
                  />
                )}
              </Space>
              <OrderCustomer
                order={order}
                onSaved={(customer) =>
                  setOrders((prev) => prev.map((o) => o.id === order.id ? { ...o, customer } : o))
                }
              />
              <OrderCustomerPo
                order={order}
                onSaved={(customerPo) =>
                  setOrders((prev) => prev.map((o) => o.id === order.id ? { ...o, customerPo } : o))
                }
              />
              <OrderNotes
                order={order}
                onSaved={(notes) =>
                  setOrders((prev) => prev.map((o) => o.id === order.id ? { ...o, notes } : o))
                }
              />
              {linkedRestocks.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <Typography.Text strong style={{ fontSize: 13 }}>Linked Containers ({linkedRestocks.length} line{linkedRestocks.length > 1 ? "s" : ""})</Typography.Text>
                  <Table
                    size="small"
                    pagination={false}
                    style={{ marginTop: 6 }}
                    rowKey="id"
                    dataSource={linkedRestocks}
                    columns={[
                      { title: "SKU", dataIndex: "sku", render: (sku) => <Link to={`/products/${encodeURIComponent(sku)}`}>{sku}</Link> },
                      { title: "Product", dataIndex: "productName" },
                      { title: "Warehouse", dataIndex: "warehouseName" },
                      { title: "Qty Incoming", dataIndex: "quantity" },
                      { title: "Expected Date", dataIndex: "expectedDate" },
                      { title: "Supplier / PO", dataIndex: "supplier", render: (v) => v || "—" },
                    ]}
                  />
                </div>
              )}
            </>
          );
        },
      }}
    />
  );

  if (error) {
    return <Alert type="error" message="Failed to load orders" description={error} showIcon />;
  }

  return (
    <Spin spinning={loading}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          Orders
        </Typography.Title>
        <Space>
          <Input.Search
            placeholder="Search order #, customer, or PO"
            allowClear
            style={{ width: 260 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            showSearch
            placeholder="Filter by customer"
            allowClear
            style={{ minWidth: 180 }}
            options={customerOptions}
            value={customerFilter}
            onChange={(v) => setCustomerFilter(v ?? null)}
            filterOption={(input, option) => option.label.toLowerCase().includes(input.toLowerCase())}
          />
          <Select
            placeholder="Filter by category"
            allowClear
            style={{ minWidth: 160 }}
            options={categoryOptions}
            value={categoryFilter}
            onChange={(v) => setCategoryFilter(v ?? null)}
          />
          <Select
            mode="multiple"
            placeholder="Filter by status (all)"
            allowClear
            style={{ minWidth: 220 }}
            options={STATUS_OPTIONS}
            value={statusFilter}
            onChange={setStatusFilter}
            maxTagCount="responsive"
          />
          <Button icon={<DownloadOutlined />} onClick={exportOrdersCsv}>
            Export CSV
          </Button>
          <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>
            Import CSV
          </Button>
          <Upload
            accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.xlsm,.csv,.doc,.docx"
            showUploadList={false}
            beforeUpload={(file) => { setPoFile(file); setModalOpen(true); return false; }}
          >
            <Button icon={<FileSearchOutlined />}>New Order from PO</Button>
          </Upload>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => { setPoFile(null); setModalOpen(true); }}>
            New Order
          </Button>
        </Space>
      </div>

      {selectedOrderIds.length > 0 && (
        <div style={{ background: "#e6f4ff", border: "1px solid #91caff", borderRadius: 6, padding: "8px 16px", marginBottom: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600 }}>{selectedOrderIds.length} order{selectedOrderIds.length > 1 ? "s" : ""} selected</span>
          <Select
            placeholder="Change status…"
            style={{ width: 180 }}
            loading={bulkStatusLoading}
            options={STATUS_OPTIONS}
            onChange={async (newStatus) => {
              setBulkStatusLoading(true);
              try {
                // One at a time so orders don't claim the same old-SKU boxes at once
                const notes = [];
                for (const id of selectedOrderIds) {
                  const result = await ordersApi.updateStatus(id, newStatus);
                  notes.push(...(result?.shadowMessages || []));
                }
                showShadowMessages(notes);
                message.success(`${selectedOrderIds.length} orders marked ${ORDER_STATUS_LABELS[newStatus]}`);
                setSelectedOrderIds([]);
                loadOrders();
              } catch (err) {
                message.error(err.message);
              } finally {
                setBulkStatusLoading(false);
              }
            }}
          />
          <Select
            placeholder="Assign warehouse…"
            style={{ width: 200 }}
            loading={bulkWarehouseLoading}
            options={warehouses.map((w) => ({ value: w.id, label: w.name }))}
            onChange={async (warehouseId) => {
              setBulkWarehouseLoading(true);
              try {
                await Promise.all(selectedOrderIds.map((id) => ordersApi.assignWarehouse(id, warehouseId)));
                message.success(`Warehouse assigned to ${selectedOrderIds.length} orders`);
                setSelectedOrderIds([]);
                loadOrders();
              } catch (err) {
                message.error(err.message);
              } finally {
                setBulkWarehouseLoading(false);
              }
            }}
          />
          <Button size="small" onClick={() => setSelectedOrderIds([])}>Clear</Button>
        </div>
      )}

      <Collapse
        activeKey={openSections}
        onChange={setOpenSections}
        items={ORDER_SECTIONS
          .filter((sec) => !statusFilter.length || sec.statuses.some((st) => statusFilter.includes(st)))
          .map((sec) => {
            const sectionOrders = filteredOrders.filter((o) => sec.statuses.includes(o.status));
            return {
              key: sec.key,
              label: (
                <span>
                  {sec.statuses.map((st) => (
                    <Tag key={st} color={ORDER_STATUS_COLORS[st]}>{ORDER_STATUS_LABELS[st]}</Tag>
                  ))}
                  <Typography.Text strong>{sectionOrders.length} order{sectionOrders.length === 1 ? "" : "s"}</Typography.Text>
                  <Typography.Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>{sec.hint}</Typography.Text>
                </span>
              ),
              children: renderOrdersTable(sectionOrders),
            };
          })}
      />

      <NewOrderModal
        key={poFile ? `po-${poFile.name}-${poFile.lastModified}` : "new"}
        open={modalOpen}
        poFile={poFile}
        onClose={() => { setModalOpen(false); setPoFile(null); }}
        onCreated={loadOrders}
        products={products}
        warehouses={warehouses}
      />

      <AddOrderLineModal
        open={!!addingLineToOrder}
        onClose={() => setAddingLineToOrder(null)}
        onAdded={loadOrders}
        orderId={addingLineToOrder?.id}
        products={products}
        warehouses={warehouses}
      />

      <EditOrderLineModal
        open={!!editingLine}
        onClose={() => setEditingLine(null)}
        onUpdated={loadOrders}
        orderId={editingLine?.orderId}
        orderStatus={editingLine?.orderStatus}
        line={editingLine?.line}
        warehouses={warehouses}
        products={products}
      />

      <BulkImportOrdersModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={loadOrders}
        products={products}
        warehouses={warehouses}
      />

      <SplitOrderModal key={splitOrder?.id ?? "none"} order={splitOrder} onClose={() => setSplitOrder(null)} onSplit={loadOrders} />

      <EmailOrderModal
        open={!!emailOrder}
        onClose={() => setEmailOrder(null)}
        order={emailOrder}
      />

      <Modal
        title={`Swap SKU — ${swapTarget?.line.sku}`}
        open={!!swapTarget}
        onCancel={() => setSwapTarget(null)}
        footer={null}
      >
        {swapTarget && (
          <>
            <p style={{ color: "#666", marginBottom: 12 }}>
              Swapping <strong>{swapTarget.line.sku}</strong> (qty {swapTarget.line.quantity}) to another SKU in the same group.
              Stock committed will shift automatically.
            </p>
            <Table
              size="small"
              pagination={false}
              dataSource={swapTarget.groupSkus.filter((s) => s.productId !== swapTarget.line.productId)}
              rowKey="productId"
              columns={[
                { title: "SKU", dataIndex: "sku" },
                { title: "Brand", dataIndex: "brand", render: (v) => v || "—" },
                { title: "On Hand", dataIndex: "onHand", align: "right" },
                { title: "Committed", dataIndex: "committed", align: "right" },
                { title: "Incoming", dataIndex: "incoming", align: "right" },
                {
                  title: "Available",
                  dataIndex: "available",
                  align: "right",
                  render: (v) => {
                    const enough = v >= swapTarget.line.quantity;
                    return <strong style={{ color: enough ? "#52c41a" : "#f5222d" }}>{v}</strong>;
                  },
                },
                {
                  title: "",
                  key: "swap",
                  render: (_, sku) => (
                    <Button
                      type="primary"
                      size="small"
                      loading={swapLoading}
                      onClick={async () => {
                        setSwapLoading(true);
                        try {
                          await skuGroupsApi.swapLine(swapTarget.orderId, swapTarget.line.id, sku.productId);
                          message.success(`Swapped to ${sku.sku}`);
                          setSwapTarget(null);
                          loadOrders();
                        } catch (err) {
                          message.error(err.message);
                        } finally {
                          setSwapLoading(false);
                        }
                      }}
                    >
                      Swap
                    </Button>
                  ),
                },
              ]}
            />
          </>
        )}
      </Modal>

      <Modal
        title={`Alerts — ${alertOrder?.orderNumber ?? ""}`}
        open={!!alertOrder}
        onCancel={() => setAlertOrder(null)}
        footer={null}
      >
        {alertOrder && (
          <Table
            columns={[
              {
                title: "SKU",
                dataIndex: "sku",
                render: (sku) => <Link to={`/products/${encodeURIComponent(sku)}`}>{sku}</Link>,
              },
              { title: "Warehouse", dataIndex: "warehouseName", render: (v) => v || "Unassigned" },
              { title: "Ship Date", dataIndex: "shipDate" },
              {
                title: "Issue",
                key: "issue",
                render: (_, line) => (
                  <span>
                    Projected balance {line.projection.balance}
                    {line.projection.deficit != null && ` (deficit ${line.projection.deficit})`}
                    {line.projection.date && ` — first dips below 0 on ${line.projection.date}`}
                  </span>
                ),
              },
            ]}
            dataSource={alertOrder.lines.filter((l) => !l.projection.ok)}
            rowKey="id"
            pagination={false}
            size="small"
          />
        )}
      </Modal>

      <Modal
        title="Mark as Shipped"
        open={!!shipDateModal}
        onCancel={() => setShipDateModal(null)}
        onOk={confirmShipDate}
        okText="Confirm"
        cancelText="Cancel"
      >
        <p style={{ marginBottom: 12 }}>
          This will deduct each line's quantity from on-hand stock at its assigned warehouse. Enter the ship date:
        </p>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input
            type="date"
            value={shipDateModal?.date || ""}
            onChange={(e) => setShipDateModal((prev) => ({ ...prev, date: e.target.value }))}
            style={{ width: "100%" }}
          />
          <Button
            onClick={() => setShipDateModal((prev) => ({ ...prev, date: dayjs().format("YYYY-MM-DD") }))}
          >
            Today ({dayjs().format("MMM D, YYYY")})
          </Button>
        </Space>
      </Modal>
    </Spin>
  );
}
