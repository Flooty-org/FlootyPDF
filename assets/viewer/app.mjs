import { pdfjsLib } from './pdf-global.mjs';
import { PDFDocument, StandardFonts, rgb } from './pdf-lib.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
const CMAP_URL = './cmaps/';
const CMAP_PACKED = true;
const STANDARD_FONT_DATA_URL = './standard_fonts/';
const COLORS = {
  yellow: '#ffd84d',
  green: '#5edc9a',
  blue: '#6cb8ff',
  pink: '#ff8fc7',
  red: '#ff5a4e'
};

export function createPdfViewer(root, options = {}) {
const state = {
  sessionKey: options.sessionKey || '',
  pdf: null,
  bytes: null,
  fileName: '',
  numPages: 0,
  page: 1,
  order: [],
  zoom: 1.25,
  rotation: 0,
  rendering: false,
  viewerReady: false,
  marks: [],
  docNote: '',
  bookmarks: [],
  tool: 'select',
  inkColor: '#ff5a4e',
  inkWidth: 2,
  signature: localStorage.getItem('flooty-pdf:signature') || '',
  activeTab: 'pages',
  sidebarVisible: false,
  zoomFit: true,
  spreadMode: 0,
  continuous: false,
  searchQuery: '',
  searchMatches: [],
  currentMatchIndex: -1,
  lastSearchHitKeys: new Set()
};

function pdfInteraction(kind, text, source = 'user') {
  if (source !== 'user' || typeof callJulia !== 'function') return;
  const short = String(text || kind).slice(0, 280);
  const payload = { session_id: options.sessionKey || '', kind: String(kind), text: short };
  try { callJulia('flootyPdfInteraction', JSON.stringify(payload)).catch(() => {}); } catch (e) {}
}

let lastSelection = null;


function openPdfDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('flooty-pdf', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function fileStoreKey() {
  return state.sessionKey ? 'session:' + state.sessionKey : null;
}

async function getLastFile() {
  const key = fileStoreKey();
  if (!key) return null;
  const db = await openPdfDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readonly');
      const request = tx.objectStore('files').get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || null);
    });
  } finally {
    db.close();
  }
}

async function keepLastFile() {
  const key = fileStoreKey();
  if (!state.bytes || !key) return;
  const db = await openPdfDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('files', 'readwrite');
      tx.objectStore('files').put({ name: state.fileName, bytes: state.bytes }, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const viewerContainer = root.querySelector('#viewerContainer');
const viewer = root.querySelector('#viewer');
let pdfViewerPromise = null;
let pdfViewer = null;

async function ensurePdfViewer() {
  if (pdfViewer) return pdfViewer;
  if (pdfViewerPromise) return pdfViewerPromise;
  pdfViewerPromise = (async () => {
    const { EventBus, PDFLinkService, PDFViewer, ScrollMode } = await import('./pdf_viewer.mjs');
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus });
    const instance = new PDFViewer({
      container: viewerContainer,
      viewer,
      eventBus,
      linkService,
      annotationEditorMode: 0,
      annotationEditorHighlightColors: 'yellow=#ffd84d, green=#5edc9a, blue=#6cb8ff, pink=#ff8fc7, red=#ff5a4e'
    });
    linkService.setViewer(instance);
    registerViewerEvents(instance, eventBus, ScrollMode);
    pdfViewer = instance;
    return instance;
  })();
  return pdfViewerPromise;
}
const pageElement = pageId => viewer.querySelector(`.page[data-page-number="${Number(pageId)}"]`);
function pageView(pageId) { return pdfViewer && pdfViewer._pages ? pdfViewer._pages[Number(pageId) - 1] || null : null; }
function pageBox(pageId) {
  const el = pageElement(pageId);
  return el ? { width: el.clientWidth, height: el.clientHeight, element: el } : null;
}
const pageInput = root.querySelector('#page');
const pagesLabel = root.querySelector('#pages');
const fileInfo = root.querySelector('#fileInfo');
const statusEl = root.querySelector('#status');
const dropHint = root.querySelector('#dropHint');
const sidebarContent = root.querySelector('#sidebarContent');
function setTool(name) {
  state.tool = name === 'ink' || name === 'text' || name === 'signature' || name === 'erase' ? name : 'select';
  viewer.querySelectorAll('.drawing-layer').forEach(layer => { layer.style.pointerEvents = state.tool !== 'select' ? 'auto' : 'none'; layer.classList.toggle('drawing', state.tool !== 'select'); });
  if (drawTool) drawTool.classList.toggle('active', state.tool === 'ink');
  if (textTool) textTool.classList.toggle('active', state.tool === 'text');
  if (signTool) signTool.classList.toggle('active', state.tool === 'signature');
  if (selectTool) selectTool.classList.toggle('active', state.tool === 'select');
  if (eraserTool) eraserTool.classList.toggle('active', state.tool === 'erase');
  if (state.pdf) for (const pdfPage of state.order) paintOverlays(pdfPage);
  syncViewModeButtons();
}

 const drawTool = root.querySelector('#drawTool');
const signTool = root.querySelector('#signTool');
const signDialog = root.querySelector('#signDialog');
const signatureCanvas = root.querySelector('#signatureCanvas');
const textTool = root.querySelector('#textTool');
const selectTool = root.querySelector('#selectTool');
const eraserTool = root.querySelector('#eraserTool');
const sidebarTabs = root.querySelector('#sidebarTabs');
const selectionPopover = root.querySelector('#selectionPopover');
const popoverNote = root.querySelector('#popoverNote');
const highlightColor = root.querySelector('#highlightColor');
const highlightMenu = root.querySelector('#highlightMenu');
let selectedHighlightColor = 'yellow';
let selectedHighlightHex = COLORS.yellow;
let activePopoverHighlightId = null;
let restoringSelectionOnce = false;

function setStatus(text) {
  statusEl.textContent = text || '';
}

function storageKey() {
  return 'flooty-pdf:' + state.fileName + ':' + (state.bytes ? state.bytes.byteLength : 0);
}

function persist() {
  if (!state.fileName) return;
  try {
    localStorage.setItem(storageKey(), JSON.stringify({
      page: state.page,
      zoom: state.zoom,
      rotation: state.rotation,
      order: state.order,
      marks: state.marks,
      docNote: state.docNote,
      bookmarks: state.bookmarks,
      activeTab: state.activeTab,
      sidebarVisible: state.sidebarVisible,
      spreadMode: state.spreadMode,
      continuous: state.continuous
    }));
  } catch (e) {
    console.error('persist', e);
  }
}

function restore() {
  try {
    const raw = localStorage.getItem(storageKey());
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (Array.isArray(saved.order) && saved.order.length === state.numPages) {
      state.order = saved.order;
    }
    state.zoom = Number.isFinite(saved.zoom) ? saved.zoom : state.zoom;
    state.rotation = Number.isFinite(saved.rotation) ? saved.rotation : state.rotation;
    if (Array.isArray(saved.marks)) {
      state.marks = saved.marks;
    } else if (Array.isArray(saved.annotations)) {
      state.marks = saved.annotations.map(mark => ({ ...mark, type: mark.type || 'highlight' }));
    } else {
      state.marks = [];
    }
    state.docNote = typeof saved.docNote === 'string' ? saved.docNote : '';
    state.bookmarks = Array.isArray(saved.bookmarks) ? saved.bookmarks : [];
    state.activeTab = saved.activeTab || 'pages';
    state.sidebarVisible = saved.sidebarVisible === true;
    state.spreadMode = saved.spreadMode === 1 ? 1 : 0;
    state.continuous = saved.continuous === true;
    state.page = Number.isFinite(saved.page) ? Math.min(Math.max(1, saved.page), state.numPages) : 1;
  } catch (e) {
    console.error('restore', e);
  }
}

function applySidebar() {
  const appRoot = root.querySelector('#app');
  const collapsed = !state.sidebarVisible;
  const changed = appRoot.classList.contains('sidebar-collapsed') !== collapsed;
  appRoot.classList.toggle('sidebar-collapsed', collapsed);
  if (changed && pdfViewer && state.zoomFit) pdfViewer.currentScaleValue = 'page-width';
}

function currentBookmark() {
  return !!state.bookmarks[state.page - 1];
}

function setActiveTab(tab) {
  state.activeTab = tab;
  for (const btn of sidebarTabs.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  }
  renderSidebar();
  persist();
}

async function renderSidebar() {
  applySidebar();
  sidebarContent.replaceChildren();
  if (state.activeTab === 'pages') {
    state.order.forEach((pdfPage, index) => {
      const div = document.createElement('div');
      div.className = 'sidebar-item' + (state.bookmarks[index] ? ' bookmarked' : '');
      div.textContent = 'Page ' + (index + 1) + (pdfPage !== index + 1 ? ' (PDF page ' + pdfPage + ')' : '');
      div.addEventListener('click', () => renderPage(index + 1));
      sidebarContent.appendChild(div);
    });
  } else if (state.activeTab === 'outline') {
    if (!state.pdf) return;
    try {
      const outline = (await state.pdf.getOutline()) || [];
      const visit = async (items, depth) => {
        for (const item of items || []) {
          const div = document.createElement('div');
          div.className = 'sidebar-item';
          div.style.paddingLeft = (8 + depth * 14) + 'px';
          div.textContent = item.title || 'Outline';
          div.addEventListener('click', async () => {
            try {
              let destPage = null;
              if (Array.isArray(item.dest)) {
                const pageIndex = await state.pdf.getPageIndex(item.dest[0]);
                destPage = pageIndex + 1;
              } else if (typeof item.dest === 'string') {
                const dest = await state.pdf.getDestination(item.dest);
                if (dest) destPage = (await state.pdf.getPageIndex(dest[0])) + 1;
              }
              if (destPage) {
                const display = state.order.indexOf(destPage) + 1;
                if (display > 0) renderPage(display);
              }
            } catch (e) {
              console.error('outline goto', e);
            }
          });
          sidebarContent.appendChild(div);
          if (item.items && item.items.length) await visit(item.items, depth + 1);
        }
      };
      await visit(outline, 0);
      if (!outline.length) sidebarContent.textContent = 'No outline';
    } catch (e) {
      sidebarContent.textContent = 'No outline';
    }
  }
}

function flatText(textContent) {
  return textContent && Array.isArray(textContent.items)
    ? textContent.items.map(item => item.str || '').join('')
    : '';
}

async function pageTextContent(displayPage) {
  if (!state.pdf) return { flat: '', spans: [] };
  const pdfPage = state.order[displayPage - 1];
  const page = await state.pdf.getPage(pdfPage);
  const content = await page.getTextContent({ includeMarkedContent: true });
  return { flat: flatText(content), content };
}

function flattenTextNodes(pageId = state.order[state.page - 1]) {
  const page = pageElement(pageId);
  if (!page) return [];
  return Array.from(page.querySelectorAll('.textLayer span'))
    .filter(el => el.childElementCount === 0 && (el.textContent || '').length)
    .map(el => ({ el, text: el.textContent || '' }));
}

function rangeForOffsets(start, length, pageId = state.order[state.page - 1]) {
  const nodes = flattenTextNodes(pageId);
  let offset = 0;
  let startNode = null, startOffset = 0, endNode = null, endOffset = 0;
  for (const node of nodes) {
    const next = offset + node.text.length;
    if (!startNode && start <= next) {
      startNode = node.el.firstChild;
      startOffset = Math.max(0, start - offset);
    }
    if (!endNode && start + length <= next) {
      endNode = node.el.firstChild;
      endOffset = Math.max(0, start + length - offset);
      break;
    }
    offset = next;
  }
  if (!startNode || !endNode) return null;
  try {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  } catch (e) {
    return null;
  }
}

function pageContentOrigin(pageId) {
  const el = pageElement(pageId);
  if (!el) return null;
  const layer = el.querySelector(':scope > .annotation-layer');
  if (layer) {
    const lr = layer.getBoundingClientRect();
    return { left: lr.left, top: lr.top };
  }
  const cs = window.getComputedStyle(el);
  const pr = el.getBoundingClientRect();
  return {
    left: pr.left + (parseFloat(cs.borderLeftWidth) || 0),
    top: pr.top + (parseFloat(cs.borderTopWidth) || 0)
  };
}

function rectsRelativeToPage(range, pageId) {
  const origin = pageContentOrigin(pageId) || { left: 0, top: 0 };
  return Array.from(range.getClientRects()).map(r => ({
    x: r.left - origin.left,
    y: r.top - origin.top,
    width: r.width,
    height: r.height
  }));
}

function normalizedRects(rects, pageId = state.order[state.page - 1]) {
  const box = pageBox(pageId) || { width: 1, height: 1 };
  return rects.map(r => ({ x: r.x / box.width, y: r.y / box.height, width: r.width / box.width, height: r.height / box.height }));
}

function absoluteRects(normed, pageId) {
  const box = pageBox(pageId) || { width: 1, height: 1 };
  return normed.map(r => ({ left: r.x * box.width, top: r.y * box.height, width: r.width * box.width, height: r.height * box.height }));
}

function addOverlay(container, rect, className, text, extra) {
  const div = document.createElement('div');
  div.className = className;
  div.style.left = rect.left + 'px';
  div.style.top = rect.top + 'px';
  div.style.width = Math.max(1, rect.width) + 'px';
  div.style.height = Math.max(1, rect.height) + 'px';
  if (text) div.textContent = text;
  if (extra) Object.assign(div.dataset, extra);
  container.appendChild(div);
  return div;
}

let signing = false;
let signLast = null;
function signPath(event, ctx, canvas) {
  const rect = canvas.getBoundingClientRect();
  const x = (event.clientX - rect.left) * (canvas.width / Math.max(1, rect.width));
  const y = (event.clientY - rect.top) * (canvas.height / Math.max(1, rect.height));
  if (!signLast) { ctx.moveTo(x, y); } else { ctx.lineTo(x, y); }
  return { x, y };
}
function attachSignatureCanvas() {
  if (!signatureCanvas) return;
  const ctx = signatureCanvas.getContext('2d');
  ctx.clearRect(0, 0, signatureCanvas.width, signatureCanvas.height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#111';
  signatureCanvas.addEventListener('pointerdown', event => {
    event.preventDefault();
    signatureCanvas.setPointerCapture(event.pointerId);
    signing = true;
    ctx.beginPath();
    const rect = signatureCanvas.getBoundingClientRect();
    signLast = { x: (event.clientX - rect.left) * (signatureCanvas.width / Math.max(1, rect.width)), y: (event.clientY - rect.top) * (signatureCanvas.height / Math.max(1, rect.height)) };
    ctx.moveTo(signLast.x, signLast.y);
  });
  signatureCanvas.addEventListener('pointermove', event => {
    if (!signing) return;
    const rect = signatureCanvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (signatureCanvas.width / Math.max(1, rect.width));
    const y = (event.clientY - rect.top) * (signatureCanvas.height / Math.max(1, rect.height));
    ctx.lineTo(x, y);
    ctx.stroke();
    signLast = { x, y };
  });
  signatureCanvas.addEventListener('pointerup', () => { signing = false; });
  signatureCanvas.addEventListener('pointercancel', () => { signing = false; });
}
function resetSignatureCanvas() {
  if (!signatureCanvas) return;
  const ctx = signatureCanvas.getContext('2d');
  ctx.clearRect(0, 0, signatureCanvas.width, signatureCanvas.height);
  signing = false;
  signLast = null;
}

function attachDrawingInteraction(svg, pdfPage) {
  let draft = null;
  let path = null;
  const point = event => {
    const r = svg.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (event.clientX - r.left) / Math.max(1, r.width))),
      Math.max(0, Math.min(1, (event.clientY - r.top) / Math.max(1, r.height)))
    ];
  };
  svg.addEventListener('pointerdown', event => {
    if (state.tool !== 'ink' && state.tool !== 'text' && state.tool !== 'signature' && state.tool !== 'erase') return;
    if (state.tool === 'erase') {
      const hit = event.target;
      const eraseId = hit && hit.dataset ? hit.dataset.annotationId : '';
      if (eraseId) {
        state.marks = state.marks.filter(mark => String(mark.id) !== String(eraseId));
        persist();
        paintOverlays(pdfPage);
        setStatus('Removed');
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const pt0 = point(event);
    if (state.tool === 'signature' && state.signature) {
      state.marks.push({ id: Date.now() + Math.random(), type: 'signature', pdfPage, displayPage: state.page, page: state.page, color: '#111111', src: state.signature, x: pt0[0], y: pt0[1], w: 0.34, h: 0.12 });
      setTool('select');
      persist();
      ensurePageOverlay(pdfPage); paintOverlays(pdfPage);
      return;
    }
    svg.setPointerCapture(event.pointerId);
    const pt = point(event);
    if (state.tool === 'ink') {
      draft = [pt];
      path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const box = pageBox(pdfPage) || { width: 1, height: 1 };
      path.setAttribute('d', 'M ' + (pt[0] * box.width) + ' ' + (pt[1] * box.height));
      path.setAttribute('stroke', state.inkColor);
      path.setAttribute('stroke-width', String(state.inkWidth));
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!state.pdf) return;
    const left = Math.max(0, Math.min(0.92, pt[0]));
    const top = Math.max(0, Math.min(0.92, pt[1]));
    state.marks.push({ id: Date.now() + Math.random(), type: 'freetext', pdfPage, displayPage: state.page, page: state.page, color: state.inkColor || '#ef5350', text: '', x: left, y: top, w: 0.24, h: 0.06, fontSize: 14 });
    persist();
    paintOverlays(pdfPage);
    const element = svg.parentElement.querySelector('.free-text:last-child');
    if (element) {
      element.contentEditable = 'true';
      element.tabIndex = -1;
      const place = () => {
        try {
          element.focus({ preventScroll: true });
          const range = document.createRange();
          range.selectNodeContents(element);
          range.collapse(false);
          const sel = window.getSelection();
          if (sel) { sel.removeAllRanges(); sel.addRange(range); }
        } catch (e) {}
      };
      requestAnimationFrame(() => requestAnimationFrame(place));
    }
  });
  svg.addEventListener('pointermove', event => {
    if (!draft || state.tool !== 'ink') return;
    const pt = point(event);
    draft.push(pt);
    const box = pageBox(pdfPage) || { width: 1, height: 1 };
    path.setAttribute('d', draft.map(([x, y], index) => (index === 0 ? 'M ' : 'L ') + (x * box.width) + ' ' + (y * box.height)).join(' '));
  });
  const finish = () => {
    if (!draft || draft.length < 2) { draft = null; path = null; return; }
    state.marks.push({ id: Date.now() + Math.random(), type: 'ink', pdfPage, displayPage: state.page, page: state.page, color: state.inkColor, width: state.inkWidth, points: draft });
    draft = null;
    path = null;
    persist();
    ensurePageOverlay(pdfPage); paintOverlays(pdfPage);
  };
  svg.addEventListener('pointerup', finish);
  svg.addEventListener('pointercancel', finish);
}

function ensureFloatingNote(pageId) {
  viewer.querySelectorAll('.floating-note').forEach(existing => { if (Number(existing.dataset.page) !== Number(pageId)) existing.remove(); });
  const page = pageElement(pageId);
  if (!page) return null;
  let note = page.querySelector(':scope > .floating-note');
  if (!note) {
    note = document.createElement('div');
    note.className = 'floating-note';
    note.hidden = true;
    const close = document.createElement('button');
    close.className = 'floating-note-close';
    close.textContent = '×';
    close.type = 'button';
    close.title = 'Remove annotation';
    close.dataset.action = 'delete';
    const body = document.createElement('div');
    body.className = 'floating-note-body';
    note.append(close, body);
    page.appendChild(note);
  }
  note.dataset.page = String(pageId);
  if (!note.dataset.boundHover) {
    note.dataset.boundHover = 'true';
    note.addEventListener('mouseenter', keepFloatingNote);
    note.addEventListener('mouseleave', hideFloatingNote);
  }
  note.hidden = true;
  return note;
}
function showFloatingNote(annotationId, text, rect, color = '#ffd84d', pageId = state.order[state.page - 1]) {
  const note = ensureFloatingNote(pageId);
  if (!note) return;
  const body = note.querySelector('.floating-note-body');
  const close = note.querySelector('.floating-note-close');
  const box = pageBox(pageId) || { width: 1, height: 1 };
  if (body) body.textContent = text;
  const x = Math.min(Math.max(2, box.width - 235), rect.left + rect.width + 12);
  const y = Math.max(2, Math.min(box.height - 90, rect.top + rect.height / 2 - 20));
  note.style.left = x + 'px';
  note.style.top = y + 'px';
  note.style.setProperty('--note-color', color || '#ffd84d');
  if (close) {
    close.onclick = () => {
      state.marks = state.marks.filter(mark => String(mark.id) !== String(annotationId));
      note.hidden = true;
      persist();
      paintOverlays(pageId);
    };
  }
  note.hidden = false;
}
let floatingNoteHideTimer = null;
function keepFloatingNote() {
  window.clearTimeout(floatingNoteHideTimer);
}
function hideFloatingNoteDelayed() {
  window.clearTimeout(floatingNoteHideTimer);
  floatingNoteHideTimer = window.setTimeout(hideFloatingNote, 180);
}
function hideFloatingNote() {
  window.clearTimeout(floatingNoteHideTimer);
  viewer.querySelectorAll('.floating-note').forEach(note => { note.hidden = true; });
}

function ensurePageOverlay(pdfPage) {
  const page = pageElement(pdfPage);
  if (!page) return null;
  let layer = page.querySelector(':scope > .annotation-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'annotation-layer';
    page.appendChild(layer);
  }
  let drawing = page.querySelector(':scope > .drawing-layer');
  if (!drawing) {
    drawing = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    drawing.classList.add('drawing-layer');
    page.appendChild(drawing);
    attachDrawingInteraction(drawing, pdfPage);
  }
  const width = Math.max(1, page.clientWidth || page.offsetWidth || 1);
  const height = Math.max(1, page.clientHeight || page.offsetHeight || 1);
  drawing.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  drawing.setAttribute('width', String(width));
  drawing.setAttribute('height', String(height));
  drawing.classList.toggle('drawing', state.tool === 'ink' || state.tool === 'text' || state.tool === 'signature' || state.tool === 'erase');
  drawing.style.pointerEvents = state.tool === 'select' ? 'none' : 'auto';
  drawing.style.width = '100%';
  drawing.style.height = '100%';
  return { layer, drawing, page, width, height };
}

function paintOverlays(pdfPage) {
  const activeEditor = document.activeElement;
  if (activeEditor && activeEditor.classList && activeEditor.classList.contains('free-text')) {
    const editId = activeEditor.dataset.annotationId;
    const editMark = state.marks.find(mark => String(mark.id) === String(editId));
    if (editMark) editMark.text = activeEditor.textContent || '';
  }
  const overlay = ensurePageOverlay(pdfPage);
  if (!overlay) return;
  const { layer, drawing, width, height } = overlay;
  layer.replaceChildren();
  if (drawing) drawing.replaceChildren();
  for (const ann of state.marks) {
    if (ann.pdfPage !== pdfPage) continue;
    if (ann.type === 'highlight' && Array.isArray(ann.rects)) {
      let target = null;
      for (const rect of absoluteRects(ann.rects, ann.pdfPage)) {
        target = addOverlay(layer, rect, 'annotation', '', { annotationId: String(ann.id) });
        target.style.background = ann.color;
        if (target) {
          const hoverNote = (ann.note && ann.note.trim()) ? ann.note : (ann.text ? '“' + String(ann.text).slice(0, 160) + '”' : 'Highlight — page ' + ann.displayPage);
          target.addEventListener('mouseenter', () => { showFloatingNote(ann.id, hoverNote, rect, ann.color, ann.pdfPage); keepFloatingNote(); });
          target.addEventListener('mouseleave', hideFloatingNoteDelayed);
        }
      }
    } else if (ann.type === 'signature') {
      const box = pageBox(ann.pdfPage) || { width: 1, height: 1 };
      const signatureRect = { left: ann.x * box.width, top: ann.y * box.height, width: ann.w * box.width, height: ann.h * box.height };
      const div = addOverlay(layer, signatureRect, 'signature-image', '', { annotationId: String(ann.id) });
      const sigRect = signatureRect;
      div.addEventListener('mouseenter', () => { showFloatingNote(ann.id, (ann.note && ann.note.trim()) ? ann.note : 'Signature — page ' + ann.displayPage, sigRect, ann.color, ann.pdfPage); keepFloatingNote(); });
      div.addEventListener('mouseleave', hideFloatingNoteDelayed);
      div.style.backgroundImage = 'url(' + ann.src + ')';
      div.style.backgroundRepeat = 'no-repeat';
      div.style.backgroundSize = 'contain';
      div.style.backgroundPosition = 'center';
    } else if (ann.type === 'freetext') {
      const rect = absoluteRects([{ x: ann.x, y: ann.y, width: ann.w, height: ann.h }], ann.pdfPage)[0];
      const div = addOverlay(layer, rect, 'free-text', '', { annotationId: String(ann.id) });
      div.addEventListener('mouseenter', () => { showFloatingNote(ann.id, (ann.note && ann.note.trim()) ? ann.note : (ann.text ? String(ann.text) : 'Text — page ' + ann.displayPage), rect, ann.color, ann.pdfPage); keepFloatingNote(); });
      div.addEventListener('mouseleave', hideFloatingNoteDelayed);
      div.textContent = ann.text || '';
      div.style.color = ann.color || '#ef5350';
      div.style.fontSize = Math.max(12, Number(ann.fontSize) || 14) + 'px';
      div.style.lineHeight = '1.35';
      div.contentEditable = state.tool === 'text' ? 'true' : 'false';
      div.spellcheck = false;
      div.tabIndex = -1;
      div.addEventListener('pointerdown', event => {
        if (state.tool !== 'text') return;
        event.preventDefault();
        event.stopPropagation();
        div.focus({ preventScroll: true });
      });
      div.addEventListener('blur', () => {
        ann.text = div.textContent || '';
        div.contentEditable = state.tool === 'text' ? 'true' : 'false';
        if (!String(ann.text).trim()) {
          state.marks = state.marks.filter(mark => String(mark.id) !== String(ann.id));
        }
        persist();
      });
    } else if (ann.type === 'ink' && Array.isArray(ann.points) && drawing) {
      const svg = 'http://www.w3.org/2000/svg';
      const path = document.createElementNS(svg, 'path');
      const box = pageBox(ann.pdfPage) || { width: 1, height: 1 };
      path.setAttribute('d', ann.points.map(([x, y], i) => (i === 0 ? 'M ' : 'L ') + (x * box.width) + ' ' + (y * box.height)).join(' '));
      path.setAttribute('stroke', ann.color || '#ff5a4e');
      path.setAttribute('stroke-width', String(ann.width || 2));
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.dataset.annotationId = String(ann.id);
      path.style.pointerEvents = state.tool === 'erase' ? 'auto' : 'none';
      drawing.appendChild(path);
    }
  }
  if (state.searchQuery) {
    const current = state.searchMatches[state.currentMatchIndex];
    const currentOnPage = current && current.pdfPage === pdfPage;
    const hits = state.searchMatches.filter(match => match.pdfPage === pdfPage);
    for (const [indexOnPage, hit] of hits.entries()) {
      const range = rangeForOffsets(hit.start, hit.length);
      if (!range) continue;
      for (const rect of rectsRelativeToPage(range, pdfPage)) {
        const isCurrent = currentOnPage && hit === current;
        const hitRect = { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
        addOverlay(layer, hitRect, 'search-hit' + (isCurrent ? ' current' : ''));
      }
    }
    if (currentOnPage) {
      requestAnimationFrame(() => {
        const currentEl = layer.querySelector('.current');
        if (currentEl) currentEl.scrollIntoView({ block: 'center' });
      });
    }
  }
}

async function renderPage(p, source = 'user') {
  if (!state.pdf || !pdfViewer) return;
  state.page = Math.min(Math.max(1, Number(p) || 1), state.numPages);
  pageInput.textContent = String(state.page);
  pagesLabel.textContent = String(state.numPages);
  root.querySelector('#zoomLabel').textContent = Math.round(viewerZoom() * 100) + '%';
  const pdfPage = state.order[state.page - 1];
  pdfViewer.currentPageNumber = pdfPage;
  paintOverlays(pdfPage);
  root.querySelector('#bookmark').classList.toggle('active', currentBookmark());
  persist();
  if (source !== 'agent') pdfInteraction('goto', 'Page ' + state.page);
}

function viewerZoom() {
  return pdfViewer ? pdfViewer.currentScale : state.zoom;
}

function installPdfDocument() {
  return ensurePdfViewer().then(viewer => {
    if (!state.pdf) return;
    try { if (viewer.pdfDocument) viewer.setDocument(null); } catch (e) { console.error('viewer teardown failed', e); }
    state.viewerReady = false;
    viewer.scrollMode = 0;
    viewer.pagesRotation = state.rotation;
    viewer.currentScaleValue = String(state.zoom);
    viewer.setDocument(state.pdf);
  });
}

async function loadFile(bytes, fileName, persistLast = true, source = 'user') {
  const sourceBuffer = bytes instanceof ArrayBuffer
    ? bytes.slice(0)
    : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const arrayBuffer = sourceBuffer;
  state.bytes = new Uint8Array(arrayBuffer.slice(0));
  state.fileName = fileName || 'document.pdf';
  const task = pdfjsLib.getDocument({
    data: arrayBuffer.slice(0),
    cMapUrl: CMAP_URL,
    cMapPacked: CMAP_PACKED,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
  });
  state.pdf = await task.promise;
  state.numPages = state.pdf.numPages;
  state.order = Array.from({ length: state.numPages }, (_, i) => i + 1);
  state.marks = [];
  state.bookmarks = Array(state.numPages).fill(false);
  state.searchQuery = '';
  state.searchMatches = [];
  state.currentMatchIndex = -1;
  restore();
  if (!Array.isArray(state.bookmarks) || state.bookmarks.length !== state.numPages) {
    state.bookmarks = Array(state.numPages).fill(false);
  }
  applySidebar();
  fileInfo.textContent = state.fileName + ' · ' + state.numPages + ' page(s)';
  pdfInteraction('open', fileName);
  setStatus('Ready');
  if (persistLast) await keepLastFile();
  dropHint.classList.add('hidden');
  await installPdfDocument();
}

async function openFile(file) {
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await loadFile(bytes, file.name || 'document.pdf');
}

async function findAll(query) {
  const q = String(query || '').trim().toLowerCase();
  state.searchQuery = String(query || '').trim();
  state.searchMatches = [];
  state.currentMatchIndex = -1;
  if (!q || !state.pdf) {
    setStatus(q ? 'No query' : 'Ready');
    persist();
    return [];
  }
  for (let display = 1; display <= state.numPages; display++) {
    const info = await pageTextContent(display);
    const hay = info.flat.toLowerCase();
    let index = 0;
    while ((index = hay.indexOf(q, index)) !== -1) {
      state.searchMatches.push({ display, pdfPage: state.order[display - 1], start: index, length: q.length, page: display });
      index += q.length;
    }
  }
  if (state.searchMatches.length) {
    state.currentMatchIndex = 0;
    setStatus('Found ' + state.searchMatches.length + ' match(es)');
    await renderPage(state.searchMatches[0].display);
  } else {
    setStatus('No matches');
    persist();
  }
  return state.searchMatches;
}

async function stepMatch(delta) {
  if (!state.searchMatches.length) return false;
  state.currentMatchIndex = (state.currentMatchIndex + delta + state.searchMatches.length) % state.searchMatches.length;
  const match = state.searchMatches[state.currentMatchIndex];
  setStatus('Match ' + (state.currentMatchIndex + 1) + ' of ' + state.searchMatches.length);
  await renderPage(match.display);
  return true;
}

let preservedSelectionRange = null;

function restoreSelection() {
  if (!preservedSelectionRange) return false;
  const sel = rootSelection();
  if (!sel) return false;
  try { sel.removeAllRanges(); sel.addRange(preservedSelectionRange.cloneRange()); return true; } catch (e) { return false; }
}

function hideSelectionPopover() {
  if (!selectionPopover) return;
  selectionPopover.hidden = true;
  selectionPopover.style.display = 'none';
}

function findOverlappingHighlight(pageId, rects) {
  if (!Array.isArray(rects) || !rects.length) return null;
  const box = pageBox(pageId) || { width: 1, height: 1 };
  const scaled = rects.map(r => ({ left: r.x * box.width, top: r.y * box.height, width: r.width * box.width, height: r.height * box.height }));
  for (const mark of state.marks) {
    if (mark.type !== 'highlight' || mark.pdfPage !== pageId || !Array.isArray(mark.rects)) continue;
    const target = absoluteRects(mark.rects, pageId);
    if (target.some(a => scaled.some(b => a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top))) return mark;
  }
  return null;
}

function markPopoverColor(color) {
  if (!selectionPopover) return;
  const buttons = selectionPopover.querySelectorAll('button[data-color]');
  buttons.forEach(btn => btn.classList.toggle('selected', btn.dataset.color === color));
}

function rootSelection() {
  if (typeof root.getSelection === 'function') return root.getSelection();
  return window.getSelection();
}

function positionPopover(range) {
  if (!selectionPopover) return;
  const rects = Array.from(range.getClientRects());
  if (!rects.length) { hideSelectionPopover(); return; }
  const rect = rects[0];
  const width = 330;
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  selectionPopover.style.left = Math.min(Math.max(8, rect.left), maxLeft) + 'px';
  selectionPopover.style.top = Math.min(Math.max(8, rect.top - 42), window.innerHeight - 42) + 'px';
  selectionPopover.hidden = false;
  selectionPopover.removeAttribute('hidden');
  selectionPopover.style.display = 'flex';
  setStatus('Type a note, or choose a highlight color');
}
function captureSelection() {
  const range = selectionRange();
  if (!range) {
    if (selectionPopover && selectionPopover.contains(document.activeElement)) return;
    hideSelectionPopover();
    preservedSelectionRange = null;
    return;
  }
  preservedSelectionRange = range.cloneRange();
  positionPopover(range);
  const pdfPage = selectionPageId() || state.order[state.page - 1];
  const pageIndex = state.order.indexOf(pdfPage);
  if (pageIndex >= 0 && state.page !== pageIndex + 1) state.page = pageIndex + 1;
  const rects = rectsRelativeToPage(range, pdfPage);
  lastSelection = {
    page: state.page,
    pdfPage,
    text: range.toString(),
    rects: normalizedRects(rects, pdfPage)
  };
}


function selectionPageId() {
  const sel = rootSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const anchor = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode && sel.anchorNode.parentElement;
  const page = anchor && anchor.closest('.page');
  return page ? Number(page.dataset.pageNumber) : null;
}

function selectionRange() {
  const sel = rootSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (range.collapsed) return null;
  const page = selectionPageId();
  if (!page) return null;
  const rects = Array.from(range.getClientRects());
  if (!rects.some(r => r.width > 0 && r.height > 0)) return null;
  return range;
}

async function updateActivePopoverHighlight(color, note = '') {
  let mark = state.marks.find(item => String(item.id) === String(activePopoverHighlightId));
  if (!mark && lastSelection && Array.isArray(lastSelection.rects)) {
    mark = findOverlappingHighlight(lastSelection.pdfPage, lastSelection.rects);
  }
  if (mark) {
    mark.color = color;
    mark.note = String(note || '');
    activePopoverHighlightId = mark.id;
    persist();
    paintOverlays(mark.pdfPage);
    if (note) pdfInteraction('note', (mark.text ? '[on: ' + String(mark.text).slice(0, 120) + '] ' : '') + String(note));
    return mark.id;
  }
  return null;
}

async function addHighlight(color, note = '', source = 'user') {
  const range = selectionRange();
  let rects;
  let text;
  let pdfPage;
  if (range) {
    pdfPage = selectionPageId() || state.order[state.page - 1];
    const pageIndex = state.order.indexOf(pdfPage);
    if (pageIndex >= 0 && state.page !== pageIndex + 1) state.page = pageIndex + 1;
    rects = rectsRelativeToPage(range, pdfPage);
    text = range.toString();
    lastSelection = {
      page: state.page,
      pdfPage,
      text,
      rects: normalizedRects(rects, state.order[state.page - 1])
    };
  } else if (lastSelection && lastSelection.page === state.page
             && lastSelection.pdfPage === state.order[state.page - 1]
             && Array.isArray(lastSelection.rects) && lastSelection.rects.length) {
    pdfPage = lastSelection.pdfPage;
    const box = pageBox(pdfPage) || { width: 1, height: 1 };
    rects = lastSelection.rects.map(r => ({ x: r.x * box.width, y: r.y * box.height, width: r.width * box.width, height: r.height * box.height }));
    text = lastSelection.text;
    pdfPage = lastSelection.pdfPage;
  } else {
    setStatus('Select text first');
    return false;
  }
  const mark = {
    id: 'mark-' + Date.now() + '-' + Math.floor(Math.random() * 1e9),
    type: 'highlight',
    pdfPage,
    displayPage: state.page,
    page: state.page,
    color,
    note: String(note || ''),
    text,
    rects: normalizedRects(rects, pdfPage)
  };
  state.marks.push(mark);
  persist();
  paintOverlays(pdfPage);
  if (note && source === 'user') pdfInteraction('note', (text ? '[on: ' + String(text).slice(0, 120) + '] ' : '') + String(note));
  if (source !== 'agent') pdfInteraction('highlight', 'Highlighted selection');
  setStatus('Highlighted');
  return mark.id;
}

async function removeHighlight(source = 'user') {
  const range = selectionRange();
  const pdfPage = state.order[state.page - 1];
  if (!range) {
    const index = state.marks.map(a => a.pdfPage).lastIndexOf(pdfPage);
    if (index >= 0) state.marks.splice(index, 1);
    else return false;
  } else {
    const selected = rectsRelativeToPage(range, pdfPage);
    state.marks = state.marks.filter(ann => {
      if (ann.type !== 'highlight') return true;
      if (ann.pdfPage !== pdfPage) return true;
      const box = pageBox(ann.pdfPage) || { width: 1, height: 1 };
      const rects = ann.rects.map(r => ({ x: r.x * box.width, y: r.y * box.height, width: r.width * box.width, height: r.height * box.height }));
      return !rects.some(a => selected.some(s => a.x < s.x + s.width && a.x + a.width > s.x && a.y < s.y + s.height && a.y + a.height > s.y));
    });
  }
  persist();
  paintOverlays(pdfPage);
  if (source !== 'agent') pdfInteraction('remove', 'Removed highlight');
  setStatus('Highlight removed');
  return true;
}

async function clearMarks(source = 'user') {
  state.marks = [];
  persist();
  paintOverlays(state.order[state.page - 1]);
  if (source !== 'agent') pdfInteraction('clear', 'Cleared annotations');
  setStatus('Annotations removed');
  return true;
}

async function addNote(text, source = 'user') {
  const noteText = String(text || '').trim();
  if (!noteText) { setStatus('Write a note first'); return false; }
  const range = selectionRange();
  const pdfPage = state.order[state.page - 1];
  const quote = range
    ? range.toString()
    : (lastSelection && lastSelection.page === state.page
         && lastSelection.pdfPage === pdfPage ? lastSelection.text : '');
  state.marks.push({
    id: Date.now() + Math.random(),
    type: 'note',
    pdfPage,
    displayPage: state.page,
    page: state.page,
    color: '#ffd84d',
    note: noteText,
    text: quote,
    quote,
    rects: null
  });
  state.activeTab = 'notes';
  state.sidebarVisible = true;
  persist();
  applySidebar();
  await renderSidebar();
  if (source !== 'agent') pdfInteraction('note', (quote ? '[on: ' + String(quote).slice(0, 120) + '] ' : '') + noteText);
  setStatus('Note saved');
  return true;
}

function colorHex(color) {
  const map = { yellow: '#FFD84D', green: '#5EDC9A', blue: '#6CB8FF', pink: '#FF8FC7', red: '#FF5A4E' };
  const source = String(color || '').trim();
  if (/^#[0-9A-Fa-f]{3}([0-9A-Fa-f]{3})?$/.test(source)) return source;
  return map[source.toLowerCase()] || '#FFD84D';
}

function toggleBookmark() {
  const added = !state.bookmarks[state.page - 1];
  state.bookmarks[state.page - 1] = added;
  if (added) pdfInteraction('bookmark', 'Bookmarked page');
  persist();
  renderSidebar();
  root.querySelector('#bookmark').classList.toggle('active', currentBookmark());
  setStatus(currentBookmark() ? 'Bookmarked' : 'Bookmark removed');
}

function hexToRgb(hex) {
  const value = String(hex || '#ffd84d').replace('#', '');
  const int = parseInt(value.length === 3 ? value.split('').map(ch => ch + ch).join('') : value, 16);
  return rgb(((int >> 16) & 255) / 255, ((int >> 8) & 255) / 255, (int & 255) / 255);
}

async function saveCopy(source = 'user') {
  if (!state.bytes || !state.fileName) { setStatus('No PDF'); return false; }
  setStatus('Building copy…');
  try {
    const source = await PDFDocument.load(state.bytes);
    const output = await PDFDocument.create();
    const indices = state.order.map(page => page - 1);
    const copied = await output.copyPages(source, indices);
    for (const page of copied) output.addPage(page);
    const outputPages = output.getPages();
    const font = await output.embedFont(StandardFonts.Helvetica);
    state.marks.filter(annotation => annotation.type === 'highlight').forEach(annotation => {
      const displayIndex = state.order.indexOf(annotation.pdfPage);
      const page = outputPages[displayIndex];
      if (!page) return;
      const { width, height } = page.getSize();
      for (const rect of annotation.rects) {
        const x = rect.x * width;
        const w = rect.width * width;
        const h = rect.height * height;
        const y = height - (rect.y * height + h);
        page.drawRectangle({ x, y, width: w, height: h, color: hexToRgb(annotation.color), opacity: 0.38, borderOpacity: 0 });
      }
    });
    state.marks.filter(annotation => annotation.type === 'freetext').forEach(annotation => {
      const displayIndex = state.order.indexOf(annotation.pdfPage);
      const page = outputPages[displayIndex];
      if (!page) return;
      const { width, height } = page.getSize();
      const x = annotation.x * width;
      const y = height - ((annotation.y + (annotation.h || 0.06)) * height);
      const color = hexToRgb(annotation.color || '#ef5350');
      page.drawText(annotation.text || '', { x, y, size: Number(annotation.fontSize) || 14, font, color });
    });
    for (const annotation of state.marks.filter(annotation => annotation.type === 'signature')) {
      const displayIndex = state.order.indexOf(annotation.pdfPage);
      const page = outputPages[displayIndex];
      if (!page || !annotation.src) return;
      const { width, height } = page.getSize();
      const bytes = Uint8Array.from(atob(annotation.src.split(',')[1]), ch => ch.charCodeAt(0));
      const image = await output.embedPng(bytes);
      page.drawImage(image, {
        x: annotation.x * width,
        y: height - ((annotation.y + (annotation.h || 0.12)) * height),
        width: (annotation.w || 0.34) * width,
        height: (annotation.h || 0.12) * height,
      });
    }
    state.marks.filter(annotation => annotation.type === 'ink').forEach(annotation => {
      const displayIndex = state.order.indexOf(annotation.pdfPage);
      const page = outputPages[displayIndex];
      if (!page || !Array.isArray(annotation.points)) return;
      const { width, height } = page.getSize();
      const points = annotation.points.map(([x, y]) => [x * width, height - (y * height)]);
      if (points.length < 2) return;
      page.drawSvgPath('M ' + points.map(([x, y]) => x.toFixed(2) + ' ' + y.toFixed(2)).join(' L '), {
        borderColor: hexToRgb(annotation.color || '#ff5a4e'),
        borderWidth: Number(annotation.width) || 2,
        borderOpacity: 1,
      });
    });
    state.marks.filter(note => note.type === 'note').forEach(note => {
      const displayIndex = state.order.indexOf(note.pdfPage);
      const page = outputPages[displayIndex];
      if (!page) return;
      const { width, height } = page.getSize();
      const lines = String(note.text || '').match(/.{1,90}(\s|$)|.{1,90}/g) || [];
      lines.slice(0, 6).forEach((line, index) => {
        page.drawText('Note: ' + line.trim(), { x: 12, y: height - 14 - index * 12, size: 8, font, color: rgb(0.15, 0.15, 0.15) });
      });
    });
    const outputBytes = await output.save();
    const base = state.fileName.replace(/\.pdf$/i, '');
    let binary = '';
    const chunkSize = 8192;
    for (let start = 0; start < outputBytes.length; start += chunkSize) {
      binary += String.fromCharCode(...outputBytes.subarray(start, start + chunkSize));
    }
    const encoded = btoa(binary);
    if (typeof callJulia === 'function') {
      const reply = await callJulia('flootyPdfSaveCopy', JSON.stringify({
        session_id: options.sessionKey || '',
        name: base + '.copy.pdf',
        bytes: encoded
      })).catch(() => '');
      let parsed = reply;
      if (typeof reply === 'string') {
        try { parsed = JSON.parse(reply); } catch (e) { parsed = null; }
      }
      if (parsed && parsed.success && parsed.path) {
        if (source !== 'agent') pdfInteraction('save', 'Saved copy');
        setStatus('Saved to ' + parsed.path);
        return true;
      }
    }
    const a = document.createElement('a');
    a.href = 'data:application/pdf;base64,' + encoded;
    a.download = base + '.copy.pdf';
    a.click();
    if (source !== 'agent') pdfInteraction('save', 'Saved copy');
    setStatus('Copy saved');
    return true;
  } catch (error) {
    console.error('save copy', error);
    setStatus('Copy failed');
    return false;
  }
}

function reorderPage(src, dst, source = 'user') {
  const from = Number(src);
  const to = Number(dst);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < 1 || from > state.numPages || to > state.numPages) {
    setStatus('Reorder out of range');
    return false;
  }
  const [page] = state.order.splice(from - 1, 1);
  state.order.splice(to - 1, 0, page);
  persist();
  arrangeViewerPages();
  renderPage(to);
  if (source !== 'agent') pdfInteraction('reorder', 'Reordered page');
  setStatus('Page moved');
  return true;
}

function getCurrentPageText() {
  return (async () => {
    const info = await pageTextContent(state.page);
    return info.flat;
  })();
}

root.querySelector('#fileInput').addEventListener('change', e => openFile(e.target.files && e.target.files[0]));
root.querySelector('#nextPage').addEventListener('click', () => renderPage(state.page + 1));
root.querySelector('#previousPage').addEventListener('click', () => renderPage(state.page - 1));
root.querySelector('#zoomIn').addEventListener('click', () => { pdfViewer.currentScale = Math.min(4, viewerZoom() * 1.25); });
root.querySelector('#zoomOut').addEventListener('click', () => { pdfViewer.currentScale = Math.max(0.25, viewerZoom() / 1.25); });
root.querySelector('#rotate').addEventListener('click', () => { state.rotation = (state.rotation + 90) % 360; pdfViewer.pagesRotation = state.rotation; persist(); });
if (signTool && signDialog && signatureCanvas) {
  attachSignatureCanvas();
  signTool.addEventListener('click', () => {
    signDialog.hidden = !signDialog.hidden;
    if (!signDialog.hidden && !state.signature) resetSignatureCanvas();
  });
  root.querySelector('#clearSignature').addEventListener('click', resetSignatureCanvas);
  root.querySelector('#cancelSignature').addEventListener('click', () => { signDialog.hidden = true; });
  root.querySelector('#saveSignature').addEventListener('click', () => {
    state.signature = signatureCanvas.toDataURL('image/png');
    try { localStorage.setItem('flooty-pdf:signature', state.signature); } catch (e) {}
    signDialog.hidden = true;
    setTool('signature');
    setStatus('Click the page to place your signature');
  });
}


if (selectionPopover) {
  markPopoverColor(selectedHighlightColor);
  const restoreAfterInputBlur = () => restoreSelection();
  if (popoverNote) popoverNote.addEventListener('blur', restoreAfterInputBlur);
  const handlePopoverPointer = event => {
    const input = event.target.closest && event.target.closest('#popoverNote');
    if (input) return;
    event.preventDefault();
    restoreSelection();
  };
  selectionPopover.addEventListener('pointerdown', handlePopoverPointer, true);
  selectionPopover.addEventListener('mousedown', handlePopoverPointer, true);
  selectionPopover.addEventListener('click', event => {
    const input = event.target.closest && event.target.closest('#popoverNote');
    if (!input) return;
    input.focus({ preventScroll: true });
  });
  selectionPopover.addEventListener('pointerdown', event => {
    const input = event.target.closest && event.target.closest('#popoverNote');
    if (input) event.stopPropagation();
  }, true);
  if (popoverNote) popoverNote.addEventListener('focus', () => {
    if (restoringSelectionOnce) return;
    restoringSelectionOnce = true;
    restoreSelection();
    requestAnimationFrame(() => { restoringSelectionOnce = false; });
  });
  selectionPopover.addEventListener('click', async event => {
    const button = event.target.closest('button[data-color]');
    if (!button) return;
    selectedHighlightColor = button.dataset.color;
    selectedHighlightHex = button.dataset.hex;
    markPopoverColor(selectedHighlightColor);
    const note = popoverNote ? popoverNote.value : '';
    const updated = await updateActivePopoverHighlight(selectedHighlightHex, note);
    activePopoverHighlightId = updated || await addHighlight(selectedHighlightHex, note);
    setStatus('Highlight color selected');
    restoreSelection();
  });
  if (popoverNote) {
    popoverNote.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      (async () => {
        const note = popoverNote.value;
        let id = await updateActivePopoverHighlight(selectedHighlightHex, note);
        if (!id) id = await addHighlight(selectedHighlightHex, note);
        activePopoverHighlightId = id || activePopoverHighlightId;
        popoverNote.value = '';
        const sel = rootSelection();
        if (sel) sel.removeAllRanges();
        preservedSelectionRange = null;
        activePopoverHighlightId = null;
        hideSelectionPopover();
      })().catch(error => setStatus('Could not add highlight'));
    });
  }
}

drawTool?.addEventListener('click', () => setTool(state.tool === 'ink' ? 'select' : 'ink'));
textTool?.addEventListener('click', () => setTool(state.tool === 'text' ? 'select' : 'text'));
selectTool?.addEventListener('click', () => setTool('select'));
eraserTool?.addEventListener('click', () => setTool(state.tool === 'erase' ? 'select' : 'erase'));
setTool('select');

if (highlightColor && highlightMenu) {
  const setHighlightButton = color => {
    const button = highlightMenu.querySelector('[data-color="' + color + '"]');
    if (!button) return;
    highlightColor.style.setProperty('--swatch', button.style.getPropertyValue('--swatch'));
  };
  highlightColor.addEventListener('click', () => { highlightMenu.hidden = !highlightMenu.hidden; });
  highlightMenu.addEventListener('click', event => {
    const button = event.target.closest('button[data-color]');
    if (!button) return;
    selectedHighlightColor = button.dataset.color;
    selectedHighlightHex = button.dataset.hex;
    setHighlightButton(selectedHighlightColor);
    highlightMenu.hidden = true;
    addHighlight(selectedHighlightHex);
  });
}

const sidebarToggleBtn = root.querySelector('#sidebarToggle');
const applySidebarAria = () => { if (sidebarToggleBtn) sidebarToggleBtn.setAttribute('aria-expanded', String(!!state.sidebarVisible)); };
sidebarToggleBtn.addEventListener('click', () => { state.sidebarVisible = !state.sidebarVisible; applySidebar(); applySidebarAria(); persist(); });
applySidebarAria();
function syncViewModeButtons() {
  const spreadBtn = root.querySelector('#spreadToggle');
  const scrollBtn = root.querySelector('#scrollToggle');
  if (spreadBtn) {
    const two = state.spreadMode !== 0;
    spreadBtn.classList.toggle('active', two);
    spreadBtn.title = two ? 'Single-page view' : 'Two-page view';
    spreadBtn.setAttribute('aria-pressed', String(two));
  }
  if (scrollBtn) {
    scrollBtn.classList.toggle('active', state.continuous);
    scrollBtn.title = state.continuous ? 'Page-by-page scroll' : 'Continuous scroll';
    scrollBtn.setAttribute('aria-pressed', String(state.continuous));
  }
}
function toggleSpreadView() {
  state.spreadMode = state.spreadMode === 0 ? 1 : 0;
  if (pdfViewer) pdfViewer.spreadMode = state.spreadMode;
  syncViewModeButtons(); persist();
  setStatus(state.spreadMode ? 'Two-page view' : 'Single-page view');
}
function toggleScrollMode() {
  state.continuous = !state.continuous;
  if (pdfViewer) pdfViewer.scrollMode = state.continuous ? 0 : 3;
  syncViewModeButtons(); persist();
  setStatus(state.continuous ? 'Continuous scroll' : 'Page-by-page');
}
root.querySelector('#spreadToggle').addEventListener('click', toggleSpreadView);
root.querySelector('#scrollToggle').addEventListener('click', toggleScrollMode);
syncViewModeButtons();
root.querySelector('#bookmark').addEventListener('click', toggleBookmark);
root.querySelector('#saveCopy').addEventListener('click', saveCopy);
sidebarTabs.addEventListener('click', e => {
  const button = e.target.closest('button[data-tab]');
  if (button) setActiveTab(button.dataset.tab);
});
function arrangeViewerPages() {
  if (!state.order.length || !viewer) return;
  const pages = Array.from(viewer.querySelectorAll(':scope > .page'));
  const byPage = new Map(pages.map(page => [Number(page.dataset.pageNumber), page]));
  for (const pageId of state.order) {
    const page = byPage.get(Number(pageId));
    if (page) viewer.appendChild(page);
  }
}

function physicalPageNumber() {
  return state.order[state.page - 1] || 1;
}

function updatePageInputs() {
  pageInput.textContent = String(state.page);
  pagesLabel.textContent = String(state.numPages);
  root.querySelector('#zoomLabel').textContent = Math.round(viewerZoom() * 100) + '%';
}

function registerViewerEvents(viewerInstance, eventBus, ScrollMode) {
const pdfViewer = viewerInstance;
eventBus.on('pagesinit', () => {
  state.viewerReady = true;
  renderSidebar();
  state.numPages = state.pdf ? state.pdf.numPages : 0;
  state.page = Math.min(Math.max(1, state.page), state.numPages || 1);
  updatePageInputs();
  pdfViewer.spreadMode = state.spreadMode;
  pdfViewer.scrollMode = state.continuous ? 0 : ScrollMode.PAGE;
  syncViewModeButtons();
  pdfViewer.pagesRotation = state.rotation;
  if (Math.abs(state.zoom - 1.25) < 1e-9 && viewer) {
    state.zoomFit = true;
    pdfViewer.currentScaleValue = 'page-width';
  } else {
    state.zoomFit = false;
    pdfViewer.currentScaleValue = String(state.zoom);
  }
  peekUi();
  updateBookmarkPosition();
  arrangeViewerPages();
  for (const pdfPage of state.order) paintOverlays(pdfPage);
  pdfViewer.currentPageNumber = physicalPageNumber();
});
eventBus.on('pagechanging', ({ pageNumber }) => {
  const display = state.order.indexOf(Number(pageNumber));
  state.page = display >= 0 ? display + 1 : state.page;
  updatePageInputs();
  updateBookmarkPosition();
  root.querySelector('#bookmark').classList.toggle('active', currentBookmark());
  renderSidebar();
  persist();
});
eventBus.on('pagerendered', ({ pageNumber }) => {
  ensurePageOverlay(Number(pageNumber));
  paintOverlays(Number(pageNumber));
  updateBookmarkPosition();
});
eventBus.on('scalechanging', ({ scale }) => {
  state.zoom = Number(scale) || state.zoom;
  state.zoomFit = String(pdfViewer.currentScaleValue) === 'page-width';
  updatePageInputs();
  updateBookmarkPosition();
  for (const pdfPage of state.order) paintOverlays(pdfPage);
});

}

const appEl = root.querySelector('#app');
const topModesEl = root.querySelector('#pdfTopModes');
const bottomBarEl = root.querySelector('#pdfBottomBar');
const bookmarkEl = root.querySelector('#bookmark');
let uiHideTimer = null;
function setTopUi(on) { appEl.classList.toggle('pdf-top-on', !!on); }
function setBottomUi(on) { appEl.classList.toggle('pdf-bottom-on', !!on); }
function hideUiSoon() {
  clearTimeout(uiHideTimer);
  uiHideTimer = setTimeout(() => { setTopUi(false); setBottomUi(false); }, 1400);
}
function peekUi() { setTopUi(true); setBottomUi(true); hideUiSoon(); }
root.addEventListener('pointermove', event => {
  const activeEl = document.activeElement;
  const activeEditable = !!activeEl && (activeEl.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName || ''));
  if (!activeEditable && (!activeEl || !root.contains(activeEl))) {
    viewerContainer.focus({ preventScroll: true });
  }
  const rect = root.getBoundingClientRect();
  const y = event.clientY - rect.top;
  const target = event.target;
  const overModes = !!(topModesEl && target && target.closest && target.closest('#pdfTopModes'));
  const overBar = !!(bottomBarEl && target && target.closest && target.closest('#pdfBottomBar'));
  setTopUi(y <= 76 || overModes);
  setBottomUi(y >= rect.height - 96 || overBar);
});
root.addEventListener('pointerleave', () => { setTopUi(false); setBottomUi(false); });
let bookmarkRaf = 0;
function updateBookmarkPosition() {
  if (bookmarkRaf) return;
  bookmarkRaf = requestAnimationFrame(() => {
    bookmarkRaf = 0;
    if (!bookmarkEl) return;
    const sr = root.getBoundingClientRect();
    const pageEl = viewer.querySelector('.page[data-page-number="' + physicalPageNumber() + '"]');
    if (!pageEl) { bookmarkEl.style.opacity = '0'; return; }
    bookmarkEl.style.opacity = '1';
    const pr = pageEl.getBoundingClientRect();
    const left = Math.max(sr.left + 8, Math.min(pr.right - 38, sr.right - 40));
    const top = Math.max(sr.top + 8, Math.min(pr.top + 10, sr.bottom - 110));
    bookmarkEl.style.left = Math.round(left - sr.left) + 'px';
    bookmarkEl.style.top = Math.round(top - sr.top) + 'px';
  });
}
viewerContainer.addEventListener('scroll', updateBookmarkPosition, { passive: true });
window.addEventListener('resize', updateBookmarkPosition);

let lastViewerWidth = 0;
let refitTimer = 0;
new ResizeObserver(entries => {
  const width = entries[0] && entries[0].contentRect.width || 0;
  if (Math.abs(width - lastViewerWidth) < 1) return;
  lastViewerWidth = width;
  if (!pdfViewer || !state.pdf || !state.zoomFit) return;
  clearTimeout(refitTimer);
  refitTimer = setTimeout(() => {
    if (!pdfViewer || !state.zoomFit) return;
    pdfViewer.currentScaleValue = 'page-width';
    updateBookmarkPosition();
  }, 80);
}).observe(viewerContainer);

viewerContainer.tabIndex = 0;
viewerContainer.addEventListener('pointerdown', (event) => { activePopoverHighlightId = null; if (!(event.target.closest && event.target.closest('.free-text'))) viewerContainer.focus(); });
viewerContainer.addEventListener('pointerup', captureSelection);
document.addEventListener('pointerup', captureSelection, true);
document.addEventListener('selectionchange', captureSelection);
viewerContainer.addEventListener('keyup', captureSelection);
let lastPageTurn = 0;
function pageStep(delta) {
  const now = (window.performance && performance.now) ? performance.now() : Date.now();
  if (now - lastPageTurn < 220) return false;
  const next = state.page + delta;
  if (next < 1 || next > state.numPages) return false;
  lastPageTurn = now;
  renderPage(next);
  viewerContainer.scrollTop = 0;
  viewerContainer.focus({ preventScroll: true });
  return true;
}
root.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target;
  const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
  if (target && (target.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')) return;
  let handled = true;
  if (e.key === 'ArrowUp') {
    viewerContainer.scrollTop -= 90;
  } else if (e.key === 'ArrowDown') {
    viewerContainer.scrollTop += 90;
  } else if (e.key === 'PageUp' || e.key === 'PageDown') {
    const dir = e.key === 'PageUp' ? -1 : 1;
    if (!state.continuous) {
      pageStep(dir);
    } else {
      const atStart = viewerContainer.scrollTop <= 0;
      const atEnd = viewerContainer.scrollTop + viewerContainer.clientHeight >= viewerContainer.scrollHeight - 2;
      if ((dir < 0 && atStart) || (dir > 0 && atEnd)) {
        pageStep(dir);
      } else {
        viewerContainer.scrollBy({ top: dir * Math.max(1, viewerContainer.clientHeight * 0.92), behavior: 'auto' });
      }
    }
  } else if (e.key === 'Home') {
    renderPage(1);
    viewerContainer.scrollTop = 0;
  } else if (e.key === 'End') {
    renderPage(state.numPages);
  } else if (e.key === '+' || e.key === '=') {
    state.zoomFit = false;
    pdfViewer.currentScaleValue = String(Math.min(4, viewerZoom() * 1.25));
  } else if (e.key === '-' || e.key === '_') {
    state.zoomFit = false;
    pdfViewer.currentScaleValue = String(Math.max(0.25, viewerZoom() / 1.25));
  } else if (e.key === 'r' || e.key === 'R') {
    state.rotation = (state.rotation + 90) % 360;
    pdfViewer.pagesRotation = state.rotation;
    persist();
  } else if (e.key === 'b' || e.key === 'B') {
    toggleBookmark();
  } else if (e.key === 's' || e.key === 'S') {
    saveCopy('user');
  } else if (e.key === 'd' || e.key === 'D') {
    setTool(state.tool === 'ink' ? 'select' : 'ink');
  } else if (e.key === 'e' || e.key === 'E') {
    setTool(state.tool === 'erase' ? 'select' : 'erase');
  } else if (e.key === 't' || e.key === 'T') {
    setTool(state.tool === 'text' ? 'select' : 'text');
  } else if (e.key === 'Escape') {
    if (signDialog) signDialog.hidden = true;
    setTool('select');
  } else {
    handled = false;
  }
  if (!handled) return;
  e.preventDefault();
  e.stopPropagation();
});
getLastFile().then(entry => {
  if (!entry || !entry.bytes) return;
  loadFile(entry.bytes, entry.name || 'document.pdf', false).catch(err => console.error('restore last file', err));
}).catch(err => console.error('restore last file', err));

(options.host || root).addEventListener('dragover', e => { e.preventDefault(); dropHint.classList.remove('hidden'); });
(options.host || root).addEventListener('dragleave', () => dropHint.classList.add('hidden'));
(options.host || root).addEventListener('drop', e => {
  e.preventDefault();
  dropHint.classList.add('hidden');
  const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) openFile(file);
});



  const api = {
    root: root.querySelector('#app'),
    getState: () => ({
      page: state.page,
      zoom: viewerZoom(),
      rotation: state.rotation,
      spread: state.spreadMode,
      continuous: state.continuous,
      sidebar: state.sidebarVisible,
      scrollTop: viewerContainer.scrollTop,
    }),
    restoreState: (saved) => {
      if (!saved || typeof saved !== 'object') return;
      const page = Math.max(1, Number(saved.page) || 1);
      const rotation = Number(saved.rotation) || 0;
      const spread = Number(saved.spread) || 0;
      const continuous = saved.continuous !== false;
      const sidebar = saved.sidebar !== false;
      state.page = page;
      state.rotation = rotation;
      state.spreadMode = spread;
      state.continuous = continuous;
      state.sidebarVisible = sidebar;
      if (pdfViewer) {
        pdfViewer.pagesRotation = rotation;
        pdfViewer.spreadMode = spread;
        pdfViewer.scrollMode = continuous ? 0 : 3;
        pdfViewer.currentScaleValue = String(Number(saved.zoom) || 1.25);
      }
      renderPage(page, 'viewer');
      setTimeout(() => {
        viewerContainer.scrollTop = Number(saved.scrollTop) || 0;
        applySidebar();
        updateBookmarkPosition();
      }, 80);
    },
    gotoPage: (p, source = 'user') => renderPage(p, source),
    nextPage: () => renderPage(state.page + 1),
    previousPage: () => renderPage(state.page - 1),
    zoomIn: () => { pdfViewer.currentScale = Math.min(4, viewerZoom() * 1.25); },
    zoomOut: () => { pdfViewer.currentScale = Math.max(0.25, viewerZoom() / 1.25); },
    rotate: () => { state.rotation = (state.rotation + 90) % 360; pdfViewer.pagesRotation = state.rotation; persist(); },
    toggleSidebar: () => { state.sidebarVisible = !state.sidebarVisible; applySidebar(); persist(); pdfInteraction('sidebar', 'Toggled sidebar'); },
    showPages: () => setActiveTab('pages'),
    showOutline: () => setActiveTab('outline'),
    showNotes: () => setActiveTab('notes'),
    search: (q, source = 'user') => findAll(q, source),
    nextMatch: () => stepMatch(1),
    previousMatch: () => stepMatch(-1),
    currentPage: () => state.page,
    getSelectionText: () => {
      const sel = rootSelection();
      return sel && selectionRange() ? sel.toString() : '';
    },
    getPageText: () => pageTextContent(state.page).then(info => info.flat),
    highlight: (color, note = '', source = 'user') => addHighlight(colorHex(color), note, source),
    note: (text, source = 'user') => addNote(text, source),
    bookmark: () => toggleBookmark(),
    toggleSpread: () => toggleSpreadView(),
    toggleScroll: () => toggleScrollMode(),
    removeHighlight: (source = 'user') => removeHighlight(source),
    reorder: (source, target, sourceName = 'user') => reorderPage(source, target, sourceName),
    clearMarks: (source = 'user') => clearMarks(source),
    saveCopy: (source = 'user') => saveCopy(source),
    clearSearch: () => { state.searchQuery = ''; state.searchMatches = []; state.currentMatchIndex = -1; persist(); renderPage(state.page); },
    loadUrl: (url, name = 'document.pdf') => fetch(String(url)).then(response => {
      if (!response.ok) throw new Error('fetch failed: ' + response.status);
      return response.arrayBuffer();
    }).then(buffer => loadFile(buffer, name, false)).then(() => true),
    loadBytes: (bytesBase64, name = 'preview.pdf') => {
      try {
        const binary = atob(String(bytesBase64 || ''));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return loadFile(bytes.buffer, name, false).then(() => true);
      } catch (error) {
        setStatus('Preview failed: ' + (error && error.message || String(error)));
        return false;
      }
    },
    loadLast: () => getLastFile().then(entry => {
      if (!entry || !entry.bytes) return false;
      return loadFile(entry.bytes, entry.name || 'document.pdf', false).then(() => true);
    })
  };
  return api;
}
