import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Checkbox, Image, Modal, Progress, Space, Table, Tag, Typography, message } from "antd";
import { FolderOpenOutlined, PictureOutlined } from "@ant-design/icons";
import { productsApi } from "../api/inventory";
import { uploadProductImage } from "../utils/imageUpload";

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i;
const CONCURRENCY = 3;

const stemOf = (name) => name.replace(/\.[^.]+$/, "").trim().toLowerCase();
const isBoundary = (ch) => ch === undefined || !/[a-z0-9]/i.test(ch);

// Find the SKU a file is for, from its name: "26111.jpg", "26111 front.jpg",
// "26111_2.png" or "CM 26111.jpg" all match 26111. The longest SKU wins, so
// TKT-0012 isn't taken for TKT-001.
function matchSku(fileName, skus) {
  const stem = stemOf(fileName);
  if (skus.has(stem)) return skus.get(stem);
  let best = null;
  for (const [key, product] of skus) {
    if (best && key.length <= best.key.length) continue;
    let i = stem.indexOf(key);
    while (i !== -1) {
      if (isBoundary(stem[i - 1]) && isBoundary(stem[i + key.length])) {
        best = { key, product };
        break;
      }
      i = stem.indexOf(key, i + 1);
    }
  }
  return best?.product ?? null;
}

// Every file inside a dropped folder (and its subfolders)
async function filesFromDrop(dataTransfer) {
  const entries = [...dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dataTransfer.files];
  const out = [];
  async function walk(entry) {
    if (entry.isFile) {
      out.push(await new Promise((resolve, reject) => entry.file(resolve, reject)));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        for (const e of batch) await walk(e);
      } while (batch.length);
    }
  }
  for (const e of entries) await walk(e);
  return out;
}

// Pick or drop a folder of photos named by SKU; each photo becomes that
// SKU's picture. Shows what matched before anything is uploaded.
export default function BulkPhotoUploadModal({ onClose, onDone }) {
  const [products, setProducts] = useState(null);
  const [files, setFiles] = useState([]);
  const [replace, setReplace] = useState(false);
  const [progress, setProgress] = useState(null); // { done, total, failed: [{ name, error }] }
  const [dragging, setDragging] = useState(false);
  const folderInput = useRef(null);
  const filesInput = useRef(null);

  // The page mounts this only while it's open, so every open starts fresh
  useEffect(() => {
    productsApi.details().then(setProducts).catch((err) => message.error(err.message));
  }, []);

  const plan = useMemo(() => {
    if (!products) return null;
    const skus = new Map(products.map((p) => [p.sku.trim().toLowerCase(), p]));
    const images = files.filter((f) => IMAGE_EXT.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
    const used = new Set();
    const rows = images.map((file) => {
      const product = matchSku(file.name, skus);
      let state;
      if (!product) state = "no-match";
      else if (used.has(product.id)) state = "extra";
      else if (product.imageUrl && !replace) state = "has-photo";
      else state = "ready";
      if (product) used.add(product.id);
      return { key: `${file.webkitRelativePath || file.name}-${file.size}`, file, product, state };
    });
    const missing = products.filter((p) => !p.imageUrl && !used.has(p.id));
    return { rows, missing, ready: rows.filter((r) => r.state === "ready") };
  }, [products, files, replace]);

  function addFiles(list) {
    setProgress(null);
    setFiles(list.filter((f) => IMAGE_EXT.test(f.name)));
  }

  async function upload() {
    const queue = [...plan.ready];
    const state = { done: 0, total: queue.length, failed: [] };
    setProgress({ ...state });
    async function worker() {
      while (queue.length) {
        const row = queue.shift();
        try {
          await uploadProductImage(row.file, row.product.id);
        } catch (err) {
          const heic = /\.(heic|heif)$/i.test(row.file.name);
          state.failed.push({ name: row.file.name, error: heic ? "iPhone HEIC photo, save it as JPG" : err.message || "Could not read this image" });
        }
        state.done += 1;
        setProgress({ ...state, failed: [...state.failed] });
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    const ok = state.total - state.failed.length;
    message.success(`${ok} photo${ok === 1 ? "" : "s"} uploaded`);
    onDone?.();
    productsApi.details().then(setProducts).catch(() => {});
    setFiles((prev) => prev.filter((f) => state.failed.some((x) => x.name === f.name)));
  }

  const uploading = progress && progress.done < progress.total;
  const STATE_TAGS = {
    ready: <Tag color="green">Will upload</Tag>,
    "has-photo": <Tag>Already has a photo</Tag>,
    extra: <Tag>Extra photo, skipped</Tag>,
    "no-match": <Tag color="red">No SKU matches</Tag>,
  };
  const count = (s) => plan?.rows.filter((r) => r.state === s).length ?? 0;

  return (
    <Modal
      open
      title="Bulk upload photos"
      width={820}
      onCancel={uploading ? undefined : onClose}
      closable={!uploading}
      mask={{ closable: false }}
      footer={[
        <Button key="close" onClick={onClose} disabled={uploading}>Close</Button>,
        <Button key="go" type="primary" onClick={upload} loading={uploading} disabled={!plan?.ready.length}>
          Upload {plan?.ready.length || ""} photo{plan?.ready.length === 1 ? "" : "s"}
        </Button>,
      ]}
    >
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        Name each photo by its SKU, like <b>26111.jpg</b>. Extra words are fine: <b>26111 front.jpg</b> or <b>26111_2.png</b>.
        If a SKU has more than one photo, the first by name is used.
      </Typography.Paragraph>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={async (e) => { e.preventDefault(); setDragging(false); addFiles(await filesFromDrop(e.dataTransfer)); }}
        style={{
          border: `2px dashed ${dragging ? "#1677ff" : "#d9d9d9"}`, borderRadius: 8, padding: 20, textAlign: "center",
          background: dragging ? "#e6f4ff" : "#fafafa", marginBottom: 12,
        }}
      >
        <PictureOutlined style={{ fontSize: 28, color: "#999" }} />
        <div style={{ margin: "6px 0 10px" }}>Drag a folder of photos here, or</div>
        <Space>
          <Button icon={<FolderOpenOutlined />} onClick={() => folderInput.current.click()} disabled={uploading}>Choose folder</Button>
          <Button onClick={() => filesInput.current.click()} disabled={uploading}>Choose photos</Button>
        </Space>
        <input ref={folderInput} type="file" webkitdirectory="" multiple hidden onChange={(e) => { addFiles([...e.target.files]); e.target.value = ""; }} />
        <input ref={filesInput} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles([...e.target.files]); e.target.value = ""; }} />
      </div>

      {!products && <Typography.Text type="secondary">Loading SKUs…</Typography.Text>}

      {progress && (
        <Progress percent={Math.round((progress.done / Math.max(progress.total, 1)) * 100)} format={() => `${progress.done} / ${progress.total}`} style={{ marginBottom: 8 }} />
      )}
      {progress && !uploading && progress.total > progress.failed.length && (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 8 }}
          title={`${progress.total - progress.failed.length} photo${progress.total - progress.failed.length === 1 ? "" : "s"} uploaded. Pick another folder to keep going.`}
        />
      )}
      {progress?.failed.length > 0 && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 8 }}
          title={`${progress.failed.length} didn't upload`}
          description={progress.failed.map((f) => `${f.name}: ${f.error}`).join(" · ")}
        />
      )}

      {plan && plan.rows.length > 0 && (
        <>
          <Space wrap style={{ marginBottom: 8 }}>
            <Tag color="green">{count("ready")} will upload</Tag>
            {count("has-photo") > 0 && <Tag>{count("has-photo")} already have a photo</Tag>}
            {count("extra") > 0 && <Tag>{count("extra")} extra</Tag>}
            {count("no-match") > 0 && <Tag color="red">{count("no-match")} no SKU match</Tag>}
            <Checkbox checked={replace} onChange={(e) => setReplace(e.target.checked)} disabled={uploading}>
              Replace photos SKUs already have
            </Checkbox>
          </Space>
          <Table
            size="small"
            rowKey="key"
            dataSource={plan.rows}
            pagination={plan.rows.length > 50 ? { pageSize: 50 } : false}
            scroll={{ y: 320 }}
            columns={[
              { title: "File", key: "file", render: (_, r) => <span style={{ fontSize: 12 }}>{r.file.name}</span> },
              {
                title: "SKU", key: "sku", width: 230,
                render: (_, r) => (r.product ? (
                  <div style={{ fontSize: 12 }}>
                    <b>{r.product.sku}</b>
                    <div style={{ color: "#888", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 210 }}>{r.product.name}</div>
                  </div>
                ) : "—"),
              },
              {
                title: "Current", key: "current", width: 70,
                render: (_, r) => (r.product?.imageUrl ? <Image src={r.product.imageUrl} width={36} height={36} style={{ objectFit: "contain" }} /> : null),
              },
              {
                title: "Status", key: "state", width: 150,
                filters: Object.keys(STATE_TAGS).map((s) => ({ text: STATE_TAGS[s].props.children, value: s })),
                onFilter: (v, r) => r.state === v,
                render: (_, r) => STATE_TAGS[r.state],
              },
            ]}
          />
        </>
      )}

      {plan && (
        <Typography.Text type="secondary" style={{ display: "block", marginTop: 8, fontSize: 12 }}>
          {plan.missing.length
            ? `${plan.missing.length} SKU${plan.missing.length === 1 ? "" : "s"} still without a photo after this: ${plan.missing.slice(0, 12).map((p) => p.sku).join(", ")}${plan.missing.length > 12 ? "…" : ""}`
            : "Every SKU will have a photo."}
        </Typography.Text>
      )}
    </Modal>
  );
}
