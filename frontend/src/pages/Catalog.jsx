import { useEffect, useState } from "react";
import { Table, Typography, Button, Input, Spin, message, Form, Modal, Image, Select } from "antd";
import { DownloadOutlined, EditOutlined } from "@ant-design/icons";
import { catalogApi } from "../api/catalog";
import { productsApi } from "../api/inventory";
import { downloadAtsLinesheet } from "../utils/atsLinesheet";
import { downloadAvailableToSellReport } from "../utils/availableToSellReport";
import ProductWindow from "../components/ProductWindow";
import { useRole } from "../hooks/useRole";

const PUBLIC_CATALOG_URL = import.meta.env.VITE_PUBLIC_CATALOG_URL || "";

export default function Catalog() {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState([]);
  const [brandFilter, setBrandFilter] = useState([]);
  const [exporting, setExporting] = useState(false);
  const [reportModal, setReportModal] = useState(false);
  const [reportCategory, setReportCategory] = useState(null);
  const [reportBrand, setReportBrand] = useState(null);
  const { isDesigner } = useRole();

  useEffect(() => {
    catalogApi.list()
      .then(setProducts)
      .finally(() => setLoading(false));
  }, []);

  const categories = [...new Set(products.map((p) => p.category).filter(Boolean))].sort();
  const brands = [...new Set(products.map((p) => p.brand).filter(Boolean))].sort();

  async function handleDownload() {
    setDownloading(true);
    try {
      const rows = await catalogApi.availableToSell();
      const filtered = rows.filter((r) => {
        if (reportCategory && r.category !== reportCategory) return false;
        if (reportBrand && r.brand !== reportBrand) return false;
        return true;
      });
      downloadAvailableToSellReport(filtered, PUBLIC_CATALOG_URL);
      setReportModal(false);
      setReportCategory(null);
      setReportBrand(null);
    } catch (err) {
      message.error(err.message);
    } finally {
      setDownloading(false);
    }
  }

  // Brand list only offers brands in the picked categories
  const inCategories = products.filter((p) => !categoryFilter.length || categoryFilter.includes(p.category ?? null));
  const brandOptions = [...new Set(inCategories.map((p) => p.brand).filter(Boolean))].sort();
  function handleCategoryFilter(next) {
    setCategoryFilter(next);
    const left = new Set(products.filter((p) => !next.length || next.includes(p.category ?? null)).map((p) => p.brand ?? null));
    setBrandFilter((picked) => picked.filter((b) => left.has(b)));
  }

  const filtered = inCategories.filter((p) =>
    (!brandFilter.length || brandFilter.includes(p.brand ?? null)) &&
    (!search || p.sku.includes(search.toUpperCase()) || p.name.toLowerCase().includes(search.toLowerCase()))
  );

  // Catalog Export: every SKU shown right now (filters and search applied), one
  // row and picture each, in the same layout as Products > Catalog Export
  async function handleCatalogExport() {
    if (!filtered.length) {
      message.warning("No products in that selection");
      return;
    }
    setExporting(true);
    try {
      const ids = new Set(filtered.map((p) => p.id));
      const picked = (await productsApi.list()).filter((p) => ids.has(p.id));
      const title = brandFilter.length === 1 && brandFilter[0] ? brandFilter[0] : "";
      const { missingImages } = await downloadAtsLinesheet(picked, { title, catalog: true });
      if (missingImages) message.warning(`${missingImages} picture${missingImages === 1 ? "" : "s"} couldn't be loaded and were left out`);
    } catch (err) {
      message.error(`Couldn't export: ${err.message}`);
    } finally {
      setExporting(false);
    }
  }

  const columns = [
    {
      title: "Image",
      dataIndex: "imageUrl",
      width: 72,
      render: (url) => url
        ? <Image src={url} width={48} height={48} style={{ objectFit: "contain" }} />
        : <div style={{ width: 48, height: 48, background: "#f5f5f5", borderRadius: 4 }} />,
    },
    { title: "SKU", dataIndex: "sku", width: 130 },
    { title: "Product", dataIndex: "name" },
    { title: "Brand", dataIndex: "brand", render: (v) => v || "—" },
    {
      title: "Details",
      dataIndex: "attributes",
      render: (attrs) => {
        if (!attrs || !Object.keys(attrs).length) return <span style={{ color: "#bbb" }}>—</span>;
        const entries = Object.entries(attrs).filter(([, v]) => v);
        return <span style={{ color: "#595959", fontSize: 12 }}>{entries.map(([, v]) => v).join(", ")}</span>;
      },
    },
    { title: "UPC", dataIndex: "upc", render: (v) => v || "—" },
    { title: "Case Pack", dataIndex: "casePack", align: "right" },
    { title: "Wholesale", dataIndex: "wholesalePrice", align: "right", render: (v) => v ? `$${Number(v).toFixed(2)}` : "—" },
    { title: "Retail", dataIndex: "retailPrice", align: "right", render: (v) => v ? `$${Number(v).toFixed(2)}` : "—" },
    {
      title: "Description",
      dataIndex: "description",
      render: (v) => v
        ? <span style={{ color: "#595959" }}>{v.length > 60 ? v.slice(0, 60) + "…" : v}</span>
        : <span style={{ color: "#bbb" }}>—</span>,
    },
    {
      title: "",
      key: "actions",
      width: 48,
      render: (_, p) => (
        <Button icon={<EditOutlined />} type="text" onClick={() => setEditing(p)} />
      ),
    },
  ];

  return (
    <Spin spinning={loading}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>Catalog</Typography.Title>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          <Select
            mode="multiple"
            allowClear
            placeholder="All categories"
            value={categoryFilter}
            onChange={handleCategoryFilter}
            options={[...categories.map((c) => ({ value: c, label: c })), { value: null, label: "(No category)" }]}
            maxTagCount="responsive"
            style={{ width: 220 }}
          />
          <Select
            mode="multiple"
            allowClear
            placeholder="All brands"
            value={brandFilter}
            onChange={setBrandFilter}
            options={[...brandOptions.map((b) => ({ value: b, label: b })), { value: null, label: "(No brand)" }]}
            maxTagCount="responsive"
            style={{ width: 220 }}
          />
          <Input.Search
            placeholder="Search SKU or product"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 240 }}
            allowClear
          />
          {!isDesigner && (
            <Button icon={<DownloadOutlined />} loading={exporting} onClick={handleCatalogExport}>
              Catalog Export ({filtered.length})
            </Button>
          )}
          {!isDesigner && (
            <Button
              icon={<DownloadOutlined />}
              onClick={() => setReportModal(true)}
            >
              Available to Sell
            </Button>
          )}
        </div>
      </div>

      <Table
        columns={columns}
        dataSource={filtered}
        rowKey="id"
        pagination={{ defaultPageSize: 50, showSizeChanger: true }}
        size="small"
      />

      <Modal
        title="Available to Sell Report"
        open={reportModal}
        onCancel={() => { setReportModal(false); setReportCategory(null); setReportBrand(null); }}
        onOk={handleDownload}
        okText="Download Excel"
        confirmLoading={downloading}
        okButtonProps={{ icon: <DownloadOutlined /> }}
      >
        <p style={{ color: "#666", marginBottom: 16 }}>
          Filter by product type and/or brand. Leave blank to include all.
        </p>
        <Form layout="vertical">
          <Form.Item label="Product Type (Category)">
            <Select
              allowClear
              placeholder="All categories"
              value={reportCategory}
              onChange={setReportCategory}
              options={categories.map((c) => ({ value: c, label: c }))}
              style={{ width: "100%" }}
            />
          </Form.Item>
          <Form.Item label="Brand">
            <Select
              allowClear
              placeholder="All brands"
              value={reportBrand}
              onChange={setReportBrand}
              options={[{ value: null, label: "All Brands" }, ...brands.map((b) => ({ value: b, label: b }))]}
              style={{ width: "100%" }}
            />
          </Form.Item>
        </Form>
      </Modal>

      {editing && (
        <ProductWindow
          key={editing.id}
          productId={editing.id}
          initialTab="catalog"
          onClose={() => setEditing(null)}
          onSaved={() => catalogApi.list().then(setProducts)}
        />
      )}
    </Spin>
  );
}
