import "./page.js";
import * as pdfjs from "/static/pdfjs/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "/static/pdfjs/pdf.worker.min.mjs";

const bench = document.querySelector(".bench");
const canvas = document.getElementById("page-canvas");
const marks = document.getElementById("page-marks");
const sheet = document.getElementById("page-sheet");
const viewBox = document.getElementById("page-view");
const squash = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

// ---- Report page ----

let zoom = 1, turned = 0, pageNo = 0, evidence = "", drawing = 0, task;
const pdf = pdfjs.getDocument({ url: bench.dataset.pdf, wasmUrl: "/static/pdfjs/wasm/", cMapUrl: "/static/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/static/pdfjs/standard_fonts/" }).promise;
pdf.catch(() => { viewBox.textContent = "This page could not be shown here. Use Open PDF instead."; });

async function show(number, quote = "") {
  const doc = await pdf;
  pageNo = Math.min(Math.max(number, 1), doc.numPages);
  evidence = quote;
  const turn = ++drawing;
  const page = await doc.getPage(pageNo);
  const rotation = (page.rotate + turned) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: ((viewBox.clientWidth - 24) / base.width) * zoom, rotation });
  if (turn !== drawing) return;
  task?.cancel();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = sheet.style.width = `${viewport.width}px`;
  canvas.style.height = sheet.style.height = `${viewport.height}px`;
  marks.replaceChildren();
  document.getElementById("page-no").textContent = pageNo;
  const addPage = document.getElementById("add-page");
  if (addPage) addPage.value = pageNo;
  task = page.render({ canvas, viewport, transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0] });
  await task.promise.catch((err) => { if (err.name !== "RenderingCancelledException") throw err; });
  if (quote && turn === drawing) await highlight(page, viewport, quote);
}

/** Boxes the text runs that contain the quoted words. */
async function highlight(page, viewport, quote) {
  const { items } = await page.getTextContent();
  let text = "";
  const runs = items.filter((i) => i.str).map((item) => {
    const start = text.length;
    text += squash(item.str);
    return { item, start, end: text.length };
  });
  const wanted = squash(quote);
  const at = wanted.length < 4 ? -1 : text.indexOf(wanted);
  if (at < 0) return highlightField(page, viewport, wanted);
  let first;
  for (const { item, start, end } of runs) {
    if (end <= at || start >= at + wanted.length) continue;
    const [x, y] = [item.transform[4], item.transform[5]];
    const box = [...viewport.convertToViewportPoint(x, y - item.height * 0.25), ...viewport.convertToViewportPoint(x + item.width, y + item.height)];
    const mark = document.createElement("i");
    mark.style.left = `${Math.min(box[0], box[2]) - 2}px`;
    mark.style.top = `${Math.min(box[1], box[3]) - 1}px`;
    mark.style.width = `${Math.abs(box[2] - box[0]) + 4}px`;
    mark.style.height = `${Math.abs(box[3] - box[1]) + 2}px`;
    marks.append(mark);
    first ??= mark;
  }
  if (first) viewBox.scrollTo({ top: first.offsetTop - viewBox.clientHeight / 3 });
}

/** Answers typed into a fillable form are not part of the page's text. */
async function highlightField(page, viewport, wanted) {
  const field = (await page.getAnnotations()).find((a) => typeof a.fieldValue === "string" && squash(a.fieldValue).length > 3 && (wanted.includes(squash(a.fieldValue)) || squash(a.fieldValue).includes(wanted)));
  if (!field || wanted.length < 4) return;
  const [x1, y1, x2, y2] = [...viewport.convertToViewportPoint(field.rect[0], field.rect[1]), ...viewport.convertToViewportPoint(field.rect[2], field.rect[3])];
  const mark = document.createElement("i");
  Object.assign(mark.style, { left: `${Math.min(x1, x2)}px`, top: `${Math.min(y1, y2)}px`, width: `${Math.abs(x2 - x1)}px`, height: `${Math.abs(y2 - y1)}px` });
  marks.append(mark);
  viewBox.scrollTo({ top: mark.offsetTop - viewBox.clientHeight / 3 });
}

const redraw = () => show(pageNo || 1, evidence);
const turnTo = (number) => {
  const card = active();
  return show(number, card && Number(card.dataset.page) === number ? card.dataset.evidence : "");
};
document.getElementById("prev").onclick = () => turnTo(pageNo - 1);
document.getElementById("next").onclick = () => turnTo(pageNo + 1);
document.getElementById("zoom-in").onclick = () => { zoom = Math.min(zoom * 1.25, 4); redraw(); };
document.getElementById("turn").onclick = () => { turned = (turned + 90) % 360; redraw(); };
document.getElementById("zoom-out").onclick = () => { zoom = Math.max(zoom / 1.25, 0.5); redraw(); };
let resizing;
addEventListener("resize", () => { clearTimeout(resizing); resizing = setTimeout(redraw, 200); });

// ---- Findings ----

const cards = () => [...document.querySelectorAll(".finding")];
const active = () => document.querySelector(".finding.active");

const priceOptions = document.getElementById("price-options");
/** Copies the full price list into a row, keeping its current choice. */
function fillPrices(select) {
  if (select.dataset.filled) return;
  select.dataset.filled = "1";
  const chosen = select.value;
  for (const option of priceOptions.content.children) if (option.value !== chosen) select.append(option.cloneNode(true));
}
document.querySelectorAll(".add select[name=item]").forEach(fillPrices);

function open(card, { scroll = true } = {}) {
  if (!card) return;
  active()?.classList.remove("active");
  card.classList.add("active");
  card.querySelectorAll(".line select").forEach(fillPrices);
  if (scroll) card.scrollIntoView({ block: "nearest" });
  void show(Number(card.dataset.page), card.dataset.evidence);
}

function step(by) {
  const list = cards();
  const index = list.indexOf(active());
  open(list[Math.min(Math.max(index + by, 0), list.length - 1)]);
}

/** Resolves to true once saved. */
async function send(form, action) {
  const card = form.closest(".finding");
  if (card.dataset.busy) return;
  card.dataset.busy = "1";
  const body = new FormData(form);
  body.set("action", action);
  form.querySelector(".error")?.remove();
  try {
    const response = await fetch(form.getAttribute("action"), { method: "POST", body, headers: { Accept: "application/json" } });
    const result = await response.json().catch(() => ({ error: "RiserQuote didn't answer properly, so this was not saved. Wait a minute and try again." }));
    if (response.ok && !result.html) throw new Error(result.error);
    if (!response.ok) throw new Error(result.error);
    const holder = document.createElement("template");
    holder.innerHTML = result.html; // rendered and escaped by our own server
    const fresh = holder.content.firstElementChild;
    card.replaceWith(fresh);
    updateFinish(result.pending);
    const list = cards();
    const following = list.slice(list.indexOf(fresh) + 1).concat(list).find((c) => c.classList.contains("pending"));
    if (action === "approve" || action === "dismiss") {
      if (following) open(following);
      else document.getElementById("finish")?.focus();
    } else open(fresh);
    return true;
  } catch (err) {
    const p = document.createElement("p");
    p.className = "error";
    p.setAttribute("role", "alert");
    p.textContent = err instanceof TypeError ? "The connection dropped, so this was not saved. Try again." : err.message;
    form.prepend(p);
    p.scrollIntoView({ block: "nearest" });
  } finally {
    delete card.dataset.busy;
  }
}

function updateFinish(pending) {
  const finish = document.getElementById("finish");
  if (!finish) return location.reload(); // a finished review was reopened
  finish.dataset.pending = pending;
  finish.textContent = pending ? `${pending} left to decide` : "Finish review";
  finish.disabled = pending > 0;
}

document.addEventListener("click", (event) => {
  const head = event.target.closest("[data-open]");
  if (head) open(head.closest(".finding"), { scroll: false });
});
document.addEventListener("input", (event) => { const form = event.target.closest("form"); if (form) form.dataset.dirty = "1"; });
document.querySelector(".add form")?.addEventListener("submit", async (event) => {
  const unsaved = [...document.querySelectorAll(".finding form[data-dirty]")];
  if (!unsaved.length) return;
  event.preventDefault(); // adding a finding reloads the page, so save the open edits first
  const add = event.target;
  for (const form of unsaved) if (!(await send(form, "save"))) return;
  add.submit();
});
document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!form.closest(".finding")) return;
  event.preventDefault();
  void send(form, event.submitter?.value ?? "save");
});
document.addEventListener("change", (event) => {
  // Choosing an entry in the last row adds another empty row.
  if (event.target.name !== "item" || !event.target.value) return;
  const row = event.target.closest(".line");
  if (row.nextElementSibling?.classList.contains("line")) return;
  const copy = row.cloneNode(true);
  copy.querySelector("select").value = "";
  copy.querySelector("input").value = "";
  row.after(copy);
});
document.addEventListener("keydown", (event) => {
  if (event.target.closest("input, select, textarea") || event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === "j") step(1);
  else if (key === "k") step(-1);
  else if ((key === "a" || key === "x") && active()?.classList.contains("pending")) {
    const form = active().querySelector("form");
    if (key === "x" || form.reportValidity()) void send(form, key === "a" ? "approve" : "dismiss");
  } else return;
  event.preventDefault();
});

document.body.classList.add("js");
const finish = document.getElementById("finish");
if (finish) updateFinish(Number(finish.dataset.pending));
const linked = location.hash.startsWith("#f-") && document.getElementById(location.hash.slice(1));
const start = linked || document.querySelector(".finding.pending") || document.querySelector(".finding");
if (start) open(start, { scroll: !!linked });
else void show(1);

if (document.querySelector("[data-refresh]")) {
  setInterval(() => { if (!document.querySelector("form[data-dirty], details[open]")) location.reload(); }, 8000);
}

// ---- Checking time: counts only while the page is visible and in use ----

if (bench.dataset.timing === "on") {
  let lastInput = Date.now();
  for (const type of ["pointermove", "keydown", "wheel"]) addEventListener(type, () => { lastInput = Date.now(); }, { passive: true });
  setInterval(() => {
    if (document.visibilityState === "visible" && Date.now() - lastInput < 60_000) void fetch(bench.dataset.time, { method: "POST" }).catch(() => {});
  }, 15_000);
}
