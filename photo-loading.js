const thumbnailUrls = new Map();
const fullPhotoUrls = new Map();
let inventoryPageObserver;
let salesThumbnailObserver;

function storedPhotoSource(item) {
  const stored = item.storagePhotos?.find(photo => photo.is_primary) || item.storagePhotos?.[0];
  return stored?.storage_path || item.photo || item.photos?.[0] || "";
}

async function thumbnailPath(item) {
  const source = storedPhotoSource(item);
  if (!source) return null;
  const hash = await hashBytes(new TextEncoder().encode(source));
  return TARGET_USER + "/" + item.id + "/thumbnails/" + hash + ".jpg";
}

function signedPhotoUrl(path) {
  return path.startsWith("https://") ? path : SB_URL + (path.startsWith("/storage/v1/") ? "" : "/storage/v1") + path;
}

function vendooThumbnailUrl(item) {
  const source = item.photo || item.photos?.[0];
  if (!source) return null;
  try {
    const url = new URL(source);
    if (url.protocol !== "https:" || url.hostname !== "images.vendoo.co" || !url.pathname.startsWith("/images/")) return null;
    url.searchParams.set("width", "160");
    url.searchParams.set("height", "160");
    url.searchParams.set("canvas", "160,160");
    return url.href;
  } catch { return null; }
}

async function loadThumbnailCells(cells) {
  const jobs = await Promise.all(cells.map(async cell => {
    const item = data.items.find(item => item.id === (cell.dataset.thumbnailId || cell.dataset.salesThumbnailId));
    if (!item) return null;
    const path = await thumbnailPath(item);
    const vendooPreview = vendooThumbnailUrl(item);
    return { cell, item, path, vendooPreview, remoteOnly: !!vendooPreview && !item.storagePhotos?.length };
  }));
  const missing = [...new Set(jobs.filter(job => job?.path && !job.remoteOnly &&
    (!thumbnailUrls.has(job.path) || thumbnailUrls.get(job.path).expires < Date.now())).map(job => job.path))];
  if (missing.length) {
    try {
      const signed = await request("/storage/v1/object/sign/" + PHOTO_BUCKET, {
        method: "POST", body: JSON.stringify({ paths: missing, expiresIn: 3600 }),
      });
      for (const entry of signed) {
        const path = entry.signedURL || entry.signedUrl;
        if (path) thumbnailUrls.set(entry.path, { url: signedPhotoUrl(path), expires: Date.now() + 3500000 });
      }
    } catch {
      // A missing thumbnail must not prevent inventory from opening.
    }
  }
  for (const job of jobs.filter(Boolean)) {
    if (!job.cell.isConnected) continue;
    const cached = thumbnailUrls.get(job.path);
    const inline = job.item.photo?.startsWith("data:image/") ? job.item.photo : null;
    const url = cached?.url || job.vendooPreview || inline;
    if (!url) { job.cell.textContent = job.path ? "Loading photo…" : "No photo"; if(job.path) queueMissingThumbnail(job); continue; }
    const image = document.createElement("img");
    image.alt = "";
    image.width = 64;
    image.height = 64;
    image.loading = "lazy";
    image.decoding = "async";
    let fallbackTried = false;
    image.onerror = () => {
      if (job.path) thumbnailUrls.delete(job.path);
      if (cached && job.vendooPreview && !fallbackTried) {
        fallbackTried = true;
        image.src = job.vendooPreview;
        return;
      }
      job.cell.textContent = "Loading photo…"; queueMissingThumbnail(job);
    };
    image.src = url;
    job.cell.replaceChildren(image);
  }
}

function loadInventoryThumbnails() {
  void loadThumbnailCells([...document.querySelectorAll("#inventoryList [data-thumbnail-id]")]);
}

function observeSalesThumbnails() {
  salesThumbnailObserver?.disconnect();
  const cells = [...document.querySelectorAll("[data-sales-thumbnail-id]")];
  if (!("IntersectionObserver" in window)) {
    void loadThumbnailCells(cells.slice(0, 30));
    return;
  }
  salesThumbnailObserver = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.isIntersecting).map(entry => entry.target);
    for (const cell of visible) salesThumbnailObserver.unobserve(cell);
    if (visible.length) void loadThumbnailCells(visible);
  }, { rootMargin: "100px" });
  for (const cell of cells) salesThumbnailObserver.observe(cell);
}

function observeInventoryPage(button) {
  inventoryPageObserver?.disconnect();
  if (!("IntersectionObserver" in window)) return;
  inventoryPageObserver = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting) && button.isConnected) {
      inventoryPageObserver.disconnect();
      button.click();
    }
  }, { rootMargin: "200px" });
  inventoryPageObserver.observe(button);
}

async function cacheOpenedItemThumbnail(item) {
  const path = await thumbnailPath(item);
  if (!path) return;
  const existing = thumbnailUrls.get(path);
  if (existing) {
    try {
      const response = await fetch(existing.url, { method: "HEAD", credentials: "omit", signal: AbortSignal.timeout(5000) });
      if (response.ok) return;
    } catch {}
    thumbnailUrls.delete(path);
  }
  const primary = item.storagePhotos?.find(photo => photo.is_primary) || item.storagePhotos?.[0];
  const source = primary?.url || item.photo || item.photos?.[0];
  if (!source) return;
  try {
    const response = await fetch(source, { credentials: "omit", signal: AbortSignal.timeout(15000) });
    if (!response.ok) return;
    const bitmap = await createImageBitmap(await response.blob());
    const scale = Math.min(160 / bitmap.width, 160 / bitmap.height, 1);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.75));
    if (!blob) return;
    await request("/storage/v1/object/" + PHOTO_BUCKET + "/" + path, {
      method: "POST", headers: { "Content-Type": "image/jpeg", "x-upsert": "false" }, body: blob,
    });
    thumbnailUrls.set(path, { url: URL.createObjectURL(blob), expires: Date.now() + 3500000 });
    const cells = [...document.querySelectorAll("[data-thumbnail-id], [data-sales-thumbnail-id]")]
      .filter(cell => (cell.dataset.thumbnailId || cell.dataset.salesThumbnailId) === item.id);
    if (cells.length) void loadThumbnailCells(cells);
  } catch {
    // Photos remain usable if their host prevents thumbnail caching.
  }
}

const openItemBeforeLazyPhotos = openItem;
openItem = async function (id = null) {
  await openItemBeforeLazyPhotos(id);
  if (!id) return;
  const item = data.items.find(item => item.id === id);
  if (!item) return;
  try {
    await Promise.all((item.storagePhotos || []).map(async photo => {
      let cached = fullPhotoUrls.get(photo.storage_path);
      if (!cached || cached.expires < Date.now()) {
        const signed = await request("/storage/v1/object/sign/" + PHOTO_BUCKET + "/" + photo.storage_path, {
          method: "POST", body: JSON.stringify({ expiresIn: 3600 }),
        });
        const path = signed.signedURL || signed.signedUrl;
        if (!path) throw Error("Could not open this photo");
        cached = { url: signedPhotoUrl(path), expires: Date.now() + 3500000 };
        fullPhotoUrls.set(photo.storage_path, cached);
      }
      photo.url = cached.url;
    }));
    if (editingId === id && document.getElementById("itemDialog").open) renderPhotoPreview();
    void cacheOpenedItemThumbnail(item);
  } catch {
    if (editingId === id) toast("Some photos could not load. Close and reopen the item to retry.");
  }
};

const thumbnailPending=new Map(), thumbnailAttempted=new Set();
let thumbnailWorkers=0;
function queueMissingThumbnail(job){
 if(!job.path||thumbnailAttempted.has(job.path)||thumbnailPending.has(job.path)){job.cell.textContent="Open for photo";return;}
 thumbnailPending.set(job.path,job);pumpMissingThumbnails();
}
function pumpMissingThumbnails(){
 while(thumbnailWorkers<2&&thumbnailPending.size){
 const [path,job]=thumbnailPending.entries().next().value;thumbnailPending.delete(path);thumbnailAttempted.add(path);thumbnailWorkers++;
 (async()=>{try{
 const primary=job.item.storagePhotos?.find(p=>p.is_primary)||job.item.storagePhotos?.[0];
 let source=primary?.url||job.item.photo||job.item.photos?.[0];
 if(primary){const signed=await request("/storage/v1/object/sign/"+PHOTO_BUCKET+"/"+primary.storage_path,{method:"POST",body:JSON.stringify({expiresIn:3600})});source=signedPhotoUrl(signed.signedURL||signed.signedUrl);}
 if(!source)return;
 const item={...job.item,storagePhotos:primary?[{...primary,url:source}]:[],photo:source};
 await cacheOpenedItemThumbnail(item);
 }catch{}finally{if(job.cell.isConnected&&!job.cell.querySelector("img"))job.cell.textContent="Open for photo";thumbnailWorkers--;pumpMissingThumbnails();}})();
 }
}
