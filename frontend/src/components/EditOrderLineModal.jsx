import { useEffect, useMemo } from "react";
import { Modal, Form, Select, InputNumber, DatePicker, message } from "antd";
import dayjs from "dayjs";
import { ordersApi } from "../api/inventory";
import { invalidateWarehouseStock, lineCountsAt, useWarehouseOptions, useWarehouseStock } from "../utils/warehouseStock";

export default function EditOrderLineModal({ open, onClose, onUpdated, orderId, orderStatus, line, warehouses, products }) {
  const [form] = Form.useForm();
  const sku = Form.useWatch("sku", form);
  const qty = Form.useWatch("quantity", form);
  const stock = useWarehouseStock(open && sku ? [sku] : []);
  const ownLine = sku === line?.sku ? lineCountsAt(line, orderStatus) : null;
  const warehouseOptions = useWarehouseOptions(warehouses, stock[sku], qty, ownLine);
  const skuOptions = useMemo(
    () => (products || []).map((p) => ({ value: p.sku, label: `${p.sku} — ${p.name}` })),
    [products]
  );

  useEffect(() => {
    if (line) {
      form.setFieldsValue({
        sku: line.sku,
        warehouseId: line.warehouseId,
        quantity: line.quantity,
        shipDate: dayjs(line.shipDate),
      });
    }
  }, [line, form]);

  async function handleOk() {
    try {
      const values = await form.validateFields();
      await ordersApi.updateLine(orderId, line.id, {
        sku: values.sku,
        warehouse_id: values.warehouseId ?? null,
        quantity: values.quantity,
        ship_date: values.shipDate.format("YYYY-MM-DD"),
      });
      invalidateWarehouseStock();
      message.success(`Line item updated for ${values.sku}`);
      onClose();
      onUpdated();
    } catch (err) {
      if (err.errorFields) return;
      message.error(`Failed to update line item: ${err.message}`);
    }
  }

  return (
    <Modal
      title={`Edit Line Item — ${line?.sku ?? ""}`}
      open={open}
      onCancel={onClose}
      onOk={handleOk}
      okText="Save"
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Form.Item name="sku" label="SKU" rules={[{ required: true, message: "Required" }]}>
          <Select
            showSearch
            options={skuOptions}
            filterOption={(input, option) => option.label.toLowerCase().includes(input.toLowerCase())}
          />
        </Form.Item>
        <Form.Item name="warehouseId" label="Warehouse">
          <Select allowClear placeholder="Unassigned" options={warehouseOptions} optionFilterProp="title" />
        </Form.Item>
        <Form.Item name="quantity" label="Qty" rules={[{ required: true, message: "Required" }]}>
          <InputNumber min={1} style={{ width: "100%" }} />
        </Form.Item>
        <Form.Item name="shipDate" label="Ship Date" rules={[{ required: true, message: "Required" }]}>
          <DatePicker style={{ width: "100%" }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
