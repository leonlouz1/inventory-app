import { useCallback, useEffect, useState } from "react";
import { Table, Button, Spin, Alert, Typography, Modal, Form, Input, message, Popconfirm, Switch, Tag, Space } from "antd";
import { PlusOutlined, DeleteOutlined, EditOutlined } from "@ant-design/icons";
import { Link, useNavigate } from "react-router-dom";
import { warehousesApi } from "../api/inventory";
import WarehouseAislesModal, { AisleTags } from "../components/WarehouseAislesModal";

// Street address, printed as the ship-from on BOLs
const ADDRESS_FIELDS = (
  <>
    <Form.Item name="address" label="Street address">
      <Input placeholder="123 Main St" />
    </Form.Item>
    <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 12 }}>
      <Form.Item name="city" label="City"><Input /></Form.Item>
      <Form.Item name="state" label="State"><Input placeholder="NJ" /></Form.Item>
      <Form.Item name="zip" label="Zip"><Input /></Form.Item>
    </div>
    <Form.Item name="phone" label="Phone"><Input /></Form.Item>
    <Form.Item
      name="countInAts"
      label="Count toward ATS"
      valuePropName="checked"
      extra="Turn off for places like POE, where a container goes straight to a buyer. Its stock, orders and restocks are then left out of totals, ATS and the inventory report."
    >
      <Switch />
    </Form.Item>
  </>
);

function NewWarehouseModal({ open, onClose, onCreated }) {
  const [form] = Form.useForm();

  async function handleOk() {
    try {
      const values = await form.validateFields();
      await warehousesApi.create(values);
      message.success(`Warehouse "${values.name}" created`);
      form.resetFields();
      onClose();
      onCreated();
    } catch (err) {
      if (err.errorFields) return;
      message.error(`Failed to create warehouse: ${err.message}`);
    }
  }

  return (
    <Modal
      title="Add Warehouse"
      open={open}
      onCancel={() => {
        form.resetFields();
        onClose();
      }}
      onOk={handleOk}
      okText="Create"
      destroyOnHidden
    >
      <Form form={form} layout="vertical" initialValues={{ countInAts: true }}>
        <Form.Item name="name" label="Name" rules={[{ required: true, message: "Required" }]}>
          <Input placeholder="Northeast" />
        </Form.Item>
        <Form.Item name="location" label="Location">
          <Input placeholder="City, state" />
        </Form.Item>
        {ADDRESS_FIELDS}
      </Form>
    </Modal>
  );
}

function EditWarehouseModal({ open, onClose, onUpdated, warehouse }) {
  const [form] = Form.useForm();

  async function handleOk() {
    try {
      const values = await form.validateFields();
      await warehousesApi.update(warehouse.id, values);
      message.success(`Warehouse "${values.name}" updated`);
      onClose();
      onUpdated();
    } catch (err) {
      if (err.errorFields) return;
      message.error(`Failed to update warehouse: ${err.message}`);
    }
  }

  return (
    <Modal
      title="Edit Warehouse"
      open={open}
      onCancel={onClose}
      onOk={handleOk}
      okText="Save"
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{
          name: warehouse?.name, location: warehouse?.location, address: warehouse?.address,
          city: warehouse?.city, state: warehouse?.state, zip: warehouse?.zip, phone: warehouse?.phone,
          countInAts: warehouse?.countInAts !== false,
        }}
      >
        <Form.Item name="name" label="Name" rules={[{ required: true, message: "Required" }]}>
          <Input placeholder="Northeast" />
        </Form.Item>
        <Form.Item name="location" label="Location">
          <Input placeholder="City, state" />
        </Form.Item>
        {ADDRESS_FIELDS}
      </Form>
    </Modal>
  );
}

export default function Warehouses() {
  const [warehouses, setWarehouses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editingWarehouse, setEditingWarehouse] = useState(null);
  const [aislesFor, setAislesFor] = useState(null);
  const navigate = useNavigate();

  const loadWarehouses = useCallback(() => {
    setLoading(true);
    return warehousesApi
      .list()
      .then((data) => {
        setWarehouses(data);
        setError(null);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadWarehouses();
  }, [loadWarehouses]);

  async function handleDelete(warehouse) {
    try {
      await warehousesApi.delete(warehouse.id);
      message.success(`${warehouse.name} deleted`);
      loadWarehouses();
    } catch (err) {
      message.error(err.message);
    }
  }

  const columns = [
    {
      title: "Name",
      dataIndex: "name",
      sorter: (a, b) => a.name.localeCompare(b.name),
      render: (name, w) => (
        <>
          <Link to={`/warehouses/${w.id}`} onClick={(e) => e.stopPropagation()}><strong>{name}</strong></Link>
          {w.countInAts === false && <Tag style={{ marginLeft: 8 }}>Not in ATS</Tag>}
        </>
      ),
    },
    {
      title: "Location",
      dataIndex: "location",
      render: (v) => v || "—",
      sorter: (a, b) => (a.location || "").localeCompare(b.location || ""),
    },
    {
      title: "Address",
      key: "address",
      render: (_, w) => (w.address ? `${w.address}, ${[w.city, w.state].filter(Boolean).join(", ")} ${w.zip || ""}`.trim() : "—"),
    },
    {
      title: "Aisles",
      key: "aisles",
      render: (_, w) => (
        <Space size={4} wrap onClick={(e) => e.stopPropagation()}>
          <AisleTags aisles={w.aisles} />
          <Button size="small" onClick={() => setAislesFor(w)}>{w.aisles?.length ? "Edit" : "Set up aisles"}</Button>
        </Space>
      ),
    },
    {
      title: "",
      key: "actions",
      render: (_, warehouse) => (
        <Space size={0}>
        <Button
          icon={<EditOutlined />}
          type="text"
          title="Edit name, address and settings"
          onClick={(e) => { e.stopPropagation(); setEditingWarehouse(warehouse); }}
        />
        <Popconfirm
          title={`Delete ${warehouse.name}?`}
          description="This is only allowed if it has no stock on hand, order lines, or restocks on record."
          onConfirm={(e) => {
            e?.stopPropagation();
            handleDelete(warehouse);
          }}
        >
          <Button icon={<DeleteOutlined />} danger type="text" onClick={(e) => e.stopPropagation()} />
        </Popconfirm>
        </Space>
      ),
    },
  ];

  if (error) {
    return <Alert type="error" message="Failed to load warehouses" description={error} showIcon />;
  }

  return (
    <Spin spinning={loading}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          Warehouses
        </Typography.Title>
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>
          Add Warehouse
        </Button>
      </div>

      <Table
        columns={columns}
        dataSource={warehouses}
        rowKey="id"
        pagination={false}
        onRow={(warehouse) => ({
          onClick: () => navigate(`/warehouses/${warehouse.id}`),
          style: { cursor: "pointer" },
        })}
      />

      {aislesFor && (
        <WarehouseAislesModal warehouse={aislesFor} onClose={() => setAislesFor(null)} onChanged={loadWarehouses} />
      )}

      <NewWarehouseModal open={addOpen} onClose={() => setAddOpen(false)} onCreated={loadWarehouses} />

      <EditWarehouseModal
        open={!!editingWarehouse}
        onClose={() => setEditingWarehouse(null)}
        onUpdated={loadWarehouses}
        warehouse={editingWarehouse}
      />
    </Spin>
  );
}
