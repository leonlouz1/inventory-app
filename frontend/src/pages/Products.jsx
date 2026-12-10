import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Table, Button, Spin, Alert, Typography, Space, Popconfirm, message, Tooltip, Input, Modal, Radio, Select, Tag, Checkbox } from "antd";
import { PlusOutlined, EditOutlined, UploadOutlined, DeleteOutlined, DownloadOutlined, SwapOutlined, PictureOutlined } from "@ant-design/icons";
import Papa from "papaparse";
import { productsApi, warehousesApi, linesheetsApi } from "../api/inventory";
import { authHeaders } from "../api/client";
import { useRole } from "../hooks/useRole";
import { downloadInventoryReport } from "../utils/inventoryReport";
import { downloadAtsLinesheet, atsLinesheetBlocks, shortDate } from "../utils/atsLinesheet";
import { NewProductModal } from "../components/ProductModals";
import ProductWindow from "../components/ProductWindow";
import BulkImportProductsModal from "../components/BulkImportProductsModal";
import BulkEditProductsModal from "../components/BulkEditProductsModal";
import BulkPhotoUploadModal from "../components/BulkPhotoUploadModal";
import WarehouseTransferModal from "../components/WarehouseTransferModal";
import { PRODUCT_CATEGORIES } from "../constants/categories";
import { PRODUCT_BRANDS } from "../constants/brands";

function downloadCsv(filename, csvText) {
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export default function Products() {
  const { isDesigner } = useRole();
  const navigate = useNavigate();
  const [products, setProducts] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [photosOpen, setPhotosOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [search, setSearch] = useState("");
  const [stockUploadOpen, setStockUploadOpen] = useState(false);
  const [stockUploading, setStockUploading] = useState(false);
  const [rollingTotalsOpen, setRollingTotalsOpen] = useState(false);
  const [rtProductMode, setRtProductMode] = useState("all");
  const [rtSelectedSkus, setRtSelectedSkus] = useState([]);
  const [rtCategories, setRtCategories] = useState([]);
  const [rtWarehouseMode, setRtWarehouseMode] = useState("all");
  const [rtWarehouseId, setRtWarehouseId] = useState(null);
  const [rtDownloading, setRtDownloading] = useState(false);
  const [selectedSkuIds, setSelectedSkuIds] = useState([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [inventoryReportOpen, setInventoryReportOpen] = useState(false);
  const [inventoryReportCategories, setInventoryReportCategories] = useState([]);
  const [inventoryReportBrands, setInventoryReportBrands] = useState([]);
  const [atsOpen, setAtsOpen] = useState(false);
  const [atsCategories, setAtsCategories] = useState([]);
  const [linesheetOpen, setLinesheetOpen] = useState(false);
  const [linesheetCategories, setLinesheetCategories] = useState([]);
  const [linesheetBrands, setLinesheetBrands] = useState([]);
  const [linesheetExporting, setLinesheetExporting] = useState(false);
  const [linesheetSending, setLinesheetSending] = useState(false);
  // "ats" = ATS Linesheet, "catalog" = Catalog Export (all SKUs, one row each)
  const [linesheetMode, setLinesheetMode] = useState("ats");
  const [inventoryReportActiveOnly, setInventoryReportActiveOnly] = useState(false);

  const filteredProducts = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return products;
    return products.filter(
      (p) => p.sku.toLowerCase().includes(term) || p.name.toLowerCase().includes(term)
    );
  }, [products, search]);

  const loadProducts = useCallback(() => {
    setLoading(true);
    return productsApi
      .list()
      .then((data) => {
        setProducts(data);
        setError(null);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadProducts();
    // Designers only see product details, so no warehouse/stock data.
    if (!isDesigner) warehousesApi.list().then(setWarehouses);
  }, [loadProducts, isDesigner]);

  function downloadStockTemplate() {
    // Wide format: SKU, Product Name, Warehouse1, Warehouse2, ...
    const warehouseNames = warehouses.map((w) => w.name);
    const header = ["SKU", "Product Name", ...warehouseNames];
    const rows = [...products]
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((p) => [
        p.sku,
        p.name,
        ...warehouses.map((w) => p.stockByWarehouse?.[w.id] ?? 0),
      ]);
    const csv = [header, ...rows].map((r) => r.map((v) => JSON.stringify(v ?? "")).join(",")).join("\n");
    downloadCsv(`stock_${new Date().toISOString().slice(0, 10)}.csv`, csv);
  }

  async function handleStockUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setStockUploading(true);
    try {
      const text = await file.text();
      Papa.parse(text, {
        header: true,
        skipEmptyLines: true,
        complete: async ({ data }) => {
          try {
            // Detect warehouse columns (everything except SKU and Product Name)
            const warehouseCols = Object.keys(data[0] || {}).filter(
              (k) => k !== "SKU" && k !== "Product Name"
            );
            const warehouseByName = Object.fromEntries(warehouses.map((w) => [w.name, w.id]));
            const rows = data.map((row) => ({
              sku: row["SKU"],
              stock: warehouseCols
                .filter((col) => warehouseByName[col] !== undefined)
                .map((col) => ({
                  warehouseId: warehouseByName[col],
                  onHand: Math.max(0, Math.round(Number(row[col]) || 0)),
                })),
            })).filter((r) => r.sku);
            await productsApi.bulkUpdateStock(rows);
            message.success(`Stock updated for ${rows.length} SKU${rows.length !== 1 ? "s" : ""}`);
            loadProducts();
            setStockUploadOpen(false);
          } catch (err) {
            message.error("Upload failed: " + err.message);
          } finally {
            setStockUploading(false);
          }
        },
        error: () => {
          message.error("Could not parse CSV");
          setStockUploading(false);
        },
      });
    } catch {
      message.error("Could not read file");
      setStockUploading(false);
    }
  }

  function handleExportAvailableToSell() {
    const rows = products
      .filter((p) => p.availableToSell > 0)
      .filter((p) => !atsCategories.length || atsCategories.includes(p.category ?? null))
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((p) => ({
        sku: p.sku,
        name: p.name,
        brand: p.brand || "",
        available_to_sell: p.availableToSell,
      }));
    const csv = Papa.unparse(rows);
    const today = new Date().toISOString().slice(0, 10);
    downloadCsv(`available_to_sell_${today}.csv`, csv);
    setAtsOpen(false);
  }

  // Products in the picked categories; the brand list only offers what's in them
  const linesheetInCategories = products.filter((p) => !linesheetCategories.length || linesheetCategories.includes(p.category ?? null));
  const linesheetBrandOptions = [...new Set(linesheetInCategories.map((p) => p.brand).filter(Boolean))].sort();

  function handleLinesheetCategories(categories) {
    setLinesheetCategories(categories);
    const brandsLeft = new Set(products
      .filter((p) => !categories.length || categories.includes(p.category ?? null))
      .map((p) => p.brand ?? null));
    setLinesheetBrands((picked) => picked.filter((b) => brandsLeft.has(b)));
  }

  // Inventory report: brand list only offers brands in the picked categories
  const inventoryReportInCategories = products.filter((p) => !inventoryReportCategories.length || inventoryReportCategories.includes(p.category ?? null));
  const inventoryReportBrandOptions = [...new Set(inventoryReportInCategories.map((p) => p.brand).filter(Boolean))].sort();

  function handleInventoryReportCategories(categories) {
    setInventoryReportCategories(categories);
    const brandsLeft = new Set(products
      .filter((p) => !categories.length || categories.includes(p.category ?? null))
      .map((p) => p.brand ?? null));
    setInventoryReportBrands((picked) => picked.filter((b) => brandsLeft.has(b)));
  }

  async function handleLinesheetDownload() {
    const picked = linesheetInCategories.filter((p) => !linesheetBrands.length || linesheetBrands.includes(p.brand ?? null));
    const catalog = linesheetMode === "catalog";
    if (catalog ? !picked.length : !atsLinesheetBlocks(picked).length) {
      message.warning(catalog ? "No products in that selection" : "Nothing available to sell or on its way in that selection");
      return;
    }
    setLinesheetExporting(true);
    try {
      const title = linesheetBrands.length === 1 && linesheetBrands[0] ? linesheetBrands[0] : "";
      const { missingImages } = await downloadAtsLinesheet(picked, { title, catalog });
      if (missingImages) message.warning(`${missingImages} picture${missingImages === 1 ? "" : "s"} couldn't be loaded and were left out`);
      setLinesheetOpen(false);
    } catch (err) {
      message.error(`Couldn't build the linesheet: ${err.message}`);
    } finally {
      setLinesheetExporting(false);
    }
  }

  // Copy the ATS linesheet into a saved linesheet (same style blocks, each
  // SKU's ATS now and per incoming date) so it can be edited and priced there.
  // A snapshot: it doesn't change when stock does.
  async function handleSendToLinesheets() {
    const picked = linesheetInCategories.filter((p) => !linesheetBrands.length || linesheetBrands.includes(p.brand ?? null));
    const blocks = atsLinesheetBlocks(picked);
    if (!blocks.length) {
      message.warning("Nothing available to sell or on its way in that selection");
      return;
    }
    setLinesheetSending(true);
    try {
      const title = linesheetBrands.length === 1 && linesheetBrands[0] ? `${linesheetBrands[0]} ` : "";
      const today = new Date();
      const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      const sheet = await linesheetsApi.create({
        name: `${title}ATS ${shortDate(iso)}`,
        items: blocks.flatMap((items, block) => items.map((p) => ({
          productId: p.id,
          block,
          price: p.wholesalePrice ?? null,
          ats: { now: p.ats.now, byDate: Object.fromEntries(Object.entries(p.ats.byDate).filter(([, q]) => q > 0)) },
        }))),
      });
      setLinesheetOpen(false);
      navigate(`/linesheets/${sheet.id}`);
    } catch (err) {
      message.error(`Couldn't send to Linesheets: ${err.message}`);
    } finally {
      setLinesheetSending(false);
    }
  }

  async function handleRollingTotalsDownload() {
    try {
      setRtDownloading(true);
      const API_BASE = `${import.meta.env.VITE_API_URL || ""}/api`;
      const params = new URLSearchParams();
      if (rtProductMode === "select" && rtSelectedSkus.length > 0) {
        params.set("skus", rtSelectedSkus.join(","));
      }
      if (rtCategories.length > 0) {
        params.set("categories", rtCategories.map((c) => c ?? "__none__").join(","));
      }
      if (rtWarehouseMode === "specific" && rtWarehouseId) {
        params.set("warehouseId", rtWarehouseId);
      }
      const res = await fetch(`${API_BASE}/reports/rolling-totals?${params}`, { headers: await authHeaders() });
      if (!res.ok) throw new Error(await res.text());
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Rolling_Totals_${new Date().toISOString().split("T")[0]}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setRollingTotalsOpen(false);
    } catch (err) {
      message.error("Failed to download: " + err.message);
    } finally {
      setRtDownloading(false);
    }
  }

  async function handleDelete(product) {
    try {
      await productsApi.delete(product.id);
      message.success(`${product.sku} deleted`);
      loadProducts();
    } catch (err) {
      message.error(err.message);
    }
  }

  const columns = useMemo(
    () => [
      {
        title: "",
        dataIndex: "imageUrl",
        width: 52,
        render: (url) => (url
          ? <img src={url} alt="" style={{ width: 36, height: 36, objectFit: "contain", borderRadius: 4 }} />
          : <div style={{ width: 36, height: 36, background: "#f5f5f5", borderRadius: 4 }} />),
      },
      {
        title: "SKU",
        dataIndex: "sku",
        sorter: (a, b) => a.sku.localeCompare(b.sku),
        render: (sku, product) => (
          <>
            {isDesigner ? sku : (
              <Link to={`/products/${encodeURIComponent(sku)}`} onClick={(e) => e.stopPropagation()}>
                {sku}
              </Link>
            )}
            {product.shadowParentSku && (
              <div><Tag color="purple" style={{ marginTop: 2 }}>shadow of {product.shadowParentSku}</Tag></div>
            )}
            {product.shadows?.length > 0 && (
              <div>
                <Tooltip title={`Shadows: ${product.shadows.map((s) => s.sku).join(", ")}`}>
                  <Tag color="geekblue" style={{ marginTop: 2 }}>
                    {product.shadows.length} shadow{product.shadows.length > 1 ? "s" : ""}
                    {product.totalWithShadows != null ? ` · ${product.totalWithShadows} total on hand` : ""}
                  </Tag>
                </Tooltip>
              </div>
            )}
          </>
        ),
      },
      { title: "Name", dataIndex: "name", sorter: (a, b) => a.name.localeCompare(b.name) },
      {
        title: "Brand",
        dataIndex: "brand",
        render: (v) => v || "—",
        filters: PRODUCT_BRANDS.map((b) => ({ text: b, value: b })),
        onFilter: (value, product) => product.brand === value,
        sorter: (a, b) => (a.brand || "").localeCompare(b.brand || ""),
      },
      {
        title: "Category",
        dataIndex: "category",
        render: (v) => v || "—",
        filters: PRODUCT_CATEGORIES.map((c) => ({ text: c, value: c })),
        onFilter: (value, product) => product.category === value,
        sorter: (a, b) => (a.category || "").localeCompare(b.category || ""),
      },
      ...(isDesigner ? [] : [
      ...warehouses.map((w) => ({
        title: w.name,
        key: `wh-${w.id}`,
        align: "right",
        render: (_, product) => product.stockByWarehouse[w.id] ?? 0,
        sorter: (a, b) => (a.stockByWarehouse[w.id] ?? 0) - (b.stockByWarehouse[w.id] ?? 0),
      })),
      {
        title: "Incoming",
        dataIndex: "incomingQty",
        align: "right",
        sorter: (a, b) => a.incomingQty - b.incomingQty,
        render: (v, p) => (
          <>
            {v > 0 ? <span style={{ color: "#389e0d", fontWeight: 500 }}>+{v}</span> : <span style={{ color: "#bbb" }}>0</span>}
            {p.onHoldQty > 0 && (
              <Tooltip title="Restocks on hold. Not counted as incoming until taken off hold.">
                <div style={{ color: "#d46b08", fontSize: 12, whiteSpace: "nowrap" }}>{p.onHoldQty} on hold</div>
              </Tooltip>
            )}
          </>
        ),
      },
      {
        title: "Pending Orders",
        dataIndex: "pendingQty",
        align: "right",
        sorter: (a, b) => a.pendingQty - b.pendingQty,
      },
      {
        title: (
          <Tooltip title="On hand minus pending (unshipped) orders, across all warehouses">
            Available to Sell
          </Tooltip>
        ),
        dataIndex: "availableToSell",
        align: "right",
        sorter: (a, b) => a.availableToSell - b.availableToSell,
        render: (v) => <span style={{ color: v < 0 ? "#cf1322" : undefined, fontWeight: 600 }}>{v}</span>,
      },
      ]),
      {
        title: "Lead Time (days)",
        dataIndex: "leadTimeDays",
        align: "right",
        sorter: (a, b) => a.leadTimeDays - b.leadTimeDays,
      },
      ...(isDesigner ? [] : [{
        title: "",
        key: "actions",
        render: (_, product) => (
          <Popconfirm
            title={`Delete ${product.sku}?`}
            description="This is only allowed if it has no order lines or restocks on record."
            onConfirm={(e) => {
              e?.stopPropagation();
              handleDelete(product);
            }}
          >
            <Button icon={<DeleteOutlined />} danger type="text" onClick={(e) => e.stopPropagation()} />
          </Popconfirm>
        ),
      }]),
    ],
    [warehouses, isDesigner]
  );

  if (error) {
    return <Alert type="error" message="Failed to load products" description={error} showIcon />;
  }

  return (
    <Spin spinning={loading}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        <Typography.Title level={5} style={{ margin: 0, flexShrink: 0 }}>
          Products
        </Typography.Title>
        <Space wrap>
          <Input.Search
            placeholder="Search SKU or name"
            allowClear
            style={{ width: 240 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {!isDesigner && <>
          <Button icon={<SwapOutlined />} onClick={() => setTransferOpen(true)}>
            Transfer Stock
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => setStockUploadOpen(true)}>
            Update Stock
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => setRollingTotalsOpen(true)}>
            Rolling Totals
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => { setInventoryReportCategories([]); setInventoryReportBrands([]); setInventoryReportOpen(true); }}>
            Inventory Report
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => { setAtsCategories([]); setAtsOpen(true); }}>
            Export Available to Sell
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => { setLinesheetMode("ats"); setLinesheetCategories([]); setLinesheetBrands([]); setLinesheetOpen(true); }}>
            ATS Linesheet
          </Button>
          <Button icon={<DownloadOutlined />} onClick={() => { setLinesheetMode("catalog"); setLinesheetCategories([]); setLinesheetBrands([]); setLinesheetOpen(true); }}>
            Catalog Export
          </Button>
          <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>
            Import CSV
          </Button>
          </>}
          <Button icon={<EditOutlined />} onClick={() => setBulkEditOpen(true)}>
            Bulk edit
          </Button>
          <Button icon={<PictureOutlined />} onClick={() => setPhotosOpen(true)}>
            Bulk upload photos
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setAddOpen(true)}>
            Add Product
          </Button>
        </Space>
      </div>

      {!isDesigner && selectedSkuIds.length > 0 && (
        <div style={{ background: "#e6f4ff", border: "1px solid #91caff", borderRadius: 6, padding: "8px 16px", marginBottom: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600 }}>{selectedSkuIds.length} SKU{selectedSkuIds.length > 1 ? "s" : ""} selected</span>
          <Button
            icon={<DownloadOutlined />}
            onClick={() => {
              const selected = products.filter((p) => selectedSkuIds.includes(p.id));
              downloadInventoryReport(selected);
            }}
          >
            Inventory Report
          </Button>
          <Popconfirm
            title={`Delete ${selectedSkuIds.length} SKU${selectedSkuIds.length > 1 ? "s" : ""}?`}
            description="This cannot be undone."
            okText="Delete"
            okButtonProps={{ danger: true }}
            onConfirm={async () => {
              setBulkDeleting(true);
              try {
                await Promise.all(selectedSkuIds.map((id) => productsApi.delete(id)));
                message.success(`${selectedSkuIds.length} SKUs deleted`);
                setSelectedSkuIds([]);
                setProducts((prev) => prev.filter((p) => !selectedSkuIds.includes(p.id)));
              } catch (err) {
                message.error(err.message);
              } finally {
                setBulkDeleting(false);
              }
            }}
          >
            <Button danger icon={<DeleteOutlined />} loading={bulkDeleting}>Delete</Button>
          </Popconfirm>
          <Button size="small" onClick={() => setSelectedSkuIds([])}>Clear</Button>
        </div>
      )}

      <Table
        columns={columns}
        dataSource={filteredProducts}
        rowKey="id"
        rowSelection={isDesigner ? undefined : {
          selectedRowKeys: selectedSkuIds,
          onChange: setSelectedSkuIds,
        }}
        pagination={{ defaultPageSize: 20, showSizeChanger: true, pageSizeOptions: ["10", "20", "50", "100"] }}
        onRow={(product) => ({
          onClick: (e) => { if (!e.target.closest(".ant-checkbox-wrapper")) setEditingProduct(product); },
          style: { cursor: "pointer" },
        })}
      />

      <NewProductModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={loadProducts}
        warehouses={warehouses}
      />

      {editingProduct && (
        <ProductWindow
          key={editingProduct.id}
          productId={editingProduct.id}
          onClose={() => setEditingProduct(null)}
          onSaved={loadProducts}
        />
      )}

      <BulkEditProductsModal open={bulkEditOpen} onClose={() => setBulkEditOpen(false)} onUpdated={loadProducts} />
      {photosOpen && <BulkPhotoUploadModal onClose={() => setPhotosOpen(false)} onDone={loadProducts} />}

      <BulkImportProductsModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={loadProducts}
        warehouses={warehouses}
      />

      <WarehouseTransferModal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        onTransferred={loadProducts}
        products={products}
        warehouses={warehouses}
      />

      <Modal
        title={linesheetMode === "catalog" ? "Catalog Export" : "ATS Linesheet"}
        open={linesheetOpen}
        onCancel={() => setLinesheetOpen(false)}
        okText="Download"
        onOk={handleLinesheetDownload}
        okButtonProps={{ loading: linesheetExporting }}
        footer={(_, { OkBtn, CancelBtn }) => (
          <>
            <CancelBtn />
            {linesheetMode === "ats" && (
              <Tooltip title="Make an editable copy in Linesheets, with each SKU's ATS">
                <Button loading={linesheetSending} onClick={handleSendToLinesheets}>Send to Linesheets</Button>
              </Tooltip>
            )}
            <OkBtn />
          </>
        )}
        destroyOnHidden
        width={420}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Pick a category, then a brand. Leave blank for all.{" "}
          {linesheetMode === "catalog"
            ? "Every SKU is included, in stock or not, each on its own row with its own picture."
            : "Styles with nothing to sell now and nothing in production or en route are left out."}
        </Typography.Paragraph>
        <Typography.Text strong>Category</Typography.Text>
        <Select
          mode="multiple"
          placeholder="All categories"
          allowClear
          style={{ width: "100%", margin: "4px 0 12px" }}
          options={[
            ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c })),
            { value: null, label: "(No category)" },
          ]}
          value={linesheetCategories}
          onChange={handleLinesheetCategories}
          maxTagCount="responsive"
        />
        <Typography.Text strong>Brand</Typography.Text>
        <Select
          mode="multiple"
          placeholder="All brands"
          allowClear
          style={{ width: "100%", marginTop: 4 }}
          options={[
            ...linesheetBrandOptions.map((b) => ({ value: b, label: b })),
            { value: null, label: "(No brand)" },
          ]}
          value={linesheetBrands}
          onChange={setLinesheetBrands}
          maxTagCount="responsive"
        />
      </Modal>

      <Modal
        title="Export Available to Sell"
        open={atsOpen}
        onCancel={() => setAtsOpen(false)}
        okText="Download"
        onOk={handleExportAvailableToSell}
        destroyOnHidden
        width={420}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Select which categories to include. Leave blank for all.
        </Typography.Paragraph>
        <Select
          mode="multiple"
          placeholder="All categories"
          allowClear
          style={{ width: "100%" }}
          options={[
            ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c })),
            { value: null, label: "(No category)" },
          ]}
          value={atsCategories}
          onChange={setAtsCategories}
          maxTagCount="responsive"
        />
      </Modal>

      <Modal
        title="Inventory Report"
        open={inventoryReportOpen}
        onCancel={() => setInventoryReportOpen(false)}
        okText="Download"
        onOk={async () => {
          let filtered = inventoryReportInCategories.filter((p) => !inventoryReportBrands.length || inventoryReportBrands.includes(p.brand ?? null));
          if (inventoryReportActiveOnly) {
            try {
              const { productIds } = await productsApi.recentActivity(180);
              const active = new Set(productIds);
              const before = filtered.length;
              // Keep anything with recent or upcoming activity, or stock on hand
              filtered = filtered.filter((p) => active.has(p.id) || (p.totalOnHand ?? 0) > 0);
              message.info(`Left out ${before - filtered.length} inactive SKU${before - filtered.length === 1 ? "" : "s"}`);
            } catch (err) {
              message.error(`Couldn't check recent activity: ${err.message}`);
              return;
            }
          }
          downloadInventoryReport(filtered);
          setInventoryReportOpen(false);
        }}
        destroyOnHidden
        width={420}
      >
        <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
          Pick a category, then a brand. Leave blank for all.
        </Typography.Paragraph>
        <Typography.Text strong>Category</Typography.Text>
        <Select
          mode="multiple"
          placeholder="All categories"
          allowClear
          style={{ width: "100%", margin: "4px 0 12px" }}
          options={[
            ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c })),
            { value: null, label: "(No category)" },
          ]}
          value={inventoryReportCategories}
          onChange={handleInventoryReportCategories}
          maxTagCount="responsive"
        />
        <Typography.Text strong>Brand</Typography.Text>
        <Select
          mode="multiple"
          placeholder="All brands"
          allowClear
          style={{ width: "100%", marginTop: 4 }}
          options={[
            ...inventoryReportBrandOptions.map((b) => ({ value: b, label: b })),
            { value: null, label: "(No brand)" },
          ]}
          value={inventoryReportBrands}
          onChange={setInventoryReportBrands}
          maxTagCount="responsive"
        />
        <Checkbox
          style={{ marginTop: 16 }}
          checked={inventoryReportActiveOnly}
          onChange={(e) => setInventoryReportActiveOnly(e.target.checked)}
        >
          Leave out inactive SKUs
        </Checkbox>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "4px 0 0 24px" }}>
          A SKU is left out only if it had no orders, restocks or containers in the last 180 days, has nothing
          upcoming (no open orders or incoming containers), and has no stock on hand.
        </Typography.Paragraph>
      </Modal>

      <Modal
        title="Update Stock Quantities"
        open={stockUploadOpen}
        onCancel={() => setStockUploadOpen(false)}
        footer={null}
        width={480}
        destroyOnHidden
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 20, marginTop: 8 }}>
          <div>
            <p style={{ margin: "0 0 10px" }}>
              Download a CSV of all your current SKUs and their stock per warehouse. Edit the quantities, then re-upload to update.
            </p>
            <Button icon={<DownloadOutlined />} onClick={downloadStockTemplate} block>
              Download Current Stock CSV
            </Button>
          </div>
          <div style={{ borderTop: "1px solid #f0f0f0", paddingTop: 16 }}>
            <p style={{ margin: "0 0 10px", fontWeight: 500 }}>Re-upload to update stock</p>
            <label style={{ display: "block" }}>
              <input
                type="file"
                accept=".csv"
                style={{ display: "none" }}
                onChange={handleStockUpload}
              />
              <Button
                icon={<UploadOutlined />}
                block
                loading={stockUploading}
                onClick={(e) => e.currentTarget.previousSibling.click()}
              >
                {stockUploading ? "Updating…" : "Upload Updated CSV"}
              </Button>
            </label>
          </div>
        </div>
      </Modal>

      <Modal
        title="Download Rolling Totals Report"
        open={rollingTotalsOpen}
        onCancel={() => setRollingTotalsOpen(false)}
        onOk={handleRollingTotalsDownload}
        okText="Download"
        confirmLoading={rtDownloading}
        okButtonProps={{ icon: <DownloadOutlined /> }}
        width={480}
        destroyOnHidden
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 24, marginTop: 16 }}>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Products</div>
            <Radio.Group
              value={rtProductMode}
              onChange={(e) => { setRtProductMode(e.target.value); setRtSelectedSkus([]); }}
              style={{ display: "flex", flexDirection: "column", gap: 8 }}
            >
              <Radio value="all">All products</Radio>
              <Radio value="select">Select specific products</Radio>
            </Radio.Group>
            {rtProductMode === "select" && (
              <Select
                mode="multiple"
                placeholder="Search and select SKUs..."
                style={{ width: "100%", marginTop: 10 }}
                value={rtSelectedSkus}
                onChange={setRtSelectedSkus}
                options={products
                  .filter((p) => !rtCategories.length || rtCategories.includes(p.category ?? null))
                  .map((p) => ({ value: p.sku, label: `${p.sku} — ${p.name}` }))}
                showSearch
                filterOption={(input, opt) => opt.label.toLowerCase().includes(input.toLowerCase())}
                allowClear
              />
            )}
          </div>

          <div>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Category</div>
            <Select
              mode="multiple"
              placeholder="All categories"
              allowClear
              style={{ width: "100%" }}
              options={[
                ...PRODUCT_CATEGORIES.map((c) => ({ value: c, label: c })),
                { value: null, label: "(No category)" },
              ]}
              value={rtCategories}
              onChange={(cats) => {
                setRtCategories(cats);
                // Drop picked SKUs that fall outside the chosen categories
                if (cats.length) setRtSelectedSkus((skus) => skus.filter((sku) => cats.includes(products.find((p) => p.sku === sku)?.category ?? null)));
              }}
              maxTagCount="responsive"
            />
          </div>

          <div>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Warehouse</div>
            <Radio.Group
              value={rtWarehouseMode}
              onChange={(e) => { setRtWarehouseMode(e.target.value); setRtWarehouseId(null); }}
              style={{ display: "flex", flexDirection: "column", gap: 8 }}
            >
              <Radio value="all">All warehouses</Radio>
              <Radio value="specific">Specific warehouse</Radio>
            </Radio.Group>
            {rtWarehouseMode === "specific" && (
              <Select
                placeholder="Select warehouse"
                style={{ width: "100%", marginTop: 10 }}
                value={rtWarehouseId}
                onChange={setRtWarehouseId}
                options={warehouses.map((w) => ({ value: w.id, label: w.name }))}
                allowClear
              />
            )}
          </div>
        </div>
      </Modal>
    </Spin>
  );
}
