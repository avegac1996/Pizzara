'use strict';
/* =========================================================================
   Pizarra colaborativa
   - Todo corre en el navegador (sirve en GitHub Pages).
   - Las PCs se comunican por un servidor MQTT público por WebSocket seguro,
     con todos los mensajes cifrados (AES-GCM) con el código de acceso + código del tablero.
   - Quien crea la pizarra es el "anfitrión": entrega el contenido a quien se une.
     Si el anfitrión finaliza o sale, la sesión se cierra y se borra todo.
   ========================================================================= */

const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const COLORS = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00', '#9c36b5', '#ffffff'];
const WIDTHS = [2, 4, 8, 16];
const TEXT_SIZES = { 2: 18, 4: 24, 8: 36, 16: 56 };
const USER_COLORS = ['#e03131', '#2f9e44', '#1971c2', '#f08c00', '#9c36b5', '#0c8599', '#c2255c', '#5f3dc4'];
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const LINE_H = 1.25;

const $ = (s) => document.querySelector(s);
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const newZ = () => Date.now() + Math.random();

/* ------------------------------ estado ------------------------------ */
const objects = new Map(); // id -> objeto
const blobs = new Map();   // archivos subidos: bid -> data URL (solo en memoria, se borran al cerrar la sesión)
const view = { x: 0, y: 0, s: 1 };
let tool = 'pen', color = COLORS[0], width = 4, fill = false;
let selection = new Set();
let drag = null;          // acción en curso con el puntero
let editing = null;       // edición de texto en curso
let spaceDown = false;
let mouseWorld = { x: 0, y: 0 };
const undoStack = [], redoStack = [];

const me = {
  id: rid(),
  name: 'Invitado ' + Math.floor(10 + Math.random() * 90),
  color: USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)],
};
const meInfo = () => ({ id: me.id, name: me.name, color: me.color });

/* ------------------------------ lienzo ------------------------------ */
const cv = $('#board');
const ctx = cv.getContext('2d');
const mctx = document.createElement('canvas').getContext('2d');
let dpr = 1;

function resize() {
  dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(innerWidth * dpr);
  cv.height = Math.round(innerHeight * dpr);
  requestDraw();
}
window.addEventListener('resize', resize);

const toWorld = (sx, sy) => ({ x: sx / view.s + view.x, y: sy / view.s + view.y });
const toScreen = (wx, wy) => ({ x: (wx - view.x) * view.s, y: (wy - view.y) * view.s });

function zoomAt(sx, sy, ns) {
  const w = toWorld(sx, sy);
  view.s = clamp(ns, 0.1, 8);
  view.x = w.x - sx / view.s;
  view.y = w.y - sy / view.s;
  $('#zoomReset').textContent = Math.round(view.s * 100) + '%';
  if (editing) placeEditor();
  requestDraw();
}

const imgCache = new Map();
function getImg(src) {
  let im = imgCache.get(src);
  if (!im) {
    im = new Image();
    im.onload = requestDraw;
    im.src = src;
    imgCache.set(src, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}

/* --------------------------- geometría --------------------------- */
function textBox(o) {
  mctx.font = `${o.size}px ${FONT}`;
  const lines = (o.text || '').split('\n');
  let w = 0;
  for (const l of lines) w = Math.max(w, mctx.measureText(l).width);
  return { x: o.x, y: o.y, w: Math.max(w, o.size * 0.5), h: lines.length * o.size * LINE_H };
}

function bbox(o) {
  switch (o.type) {
    case 'path': {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of o.pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const h = o.w / 2;
      return { x: x0 - h, y: y0 - h, w: x1 - x0 + o.w, h: y1 - y0 + o.w };
    }
    case 'line': case 'arrow': {
      const x = Math.min(o.x1, o.x2), y = Math.min(o.y1, o.y2);
      return { x, y, w: Math.abs(o.x2 - o.x1), h: Math.abs(o.y2 - o.y1) };
    }
    case 'text': return textBox(o);
    default: return normRect(o);
  }
}

function normRect(o) {
  return { x: Math.min(o.x, o.x + o.w), y: Math.min(o.y, o.y + o.h), w: Math.abs(o.w), h: Math.abs(o.h) };
}

function unionBox(list) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of list) {
    const b = bbox(o);
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const inBox = (p, b, tol) => p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;

function hitStroke(o, p, tol) {
  if (o.type === 'path') {
    const t = o.w / 2 + tol;
    if (o.pts.length === 1) return Math.hypot(p.x - o.pts[0][0], p.y - o.pts[0][1]) <= t;
    for (let i = 1; i < o.pts.length; i++) {
      if (distSeg(p.x, p.y, o.pts[i - 1][0], o.pts[i - 1][1], o.pts[i][0], o.pts[i][1]) <= t) return true;
    }
    return false;
  }
  if (o.type === 'line' || o.type === 'arrow') return distSeg(p.x, p.y, o.x1, o.y1, o.x2, o.y2) <= o.w / 2 + tol;
  return null;
}

// Para seleccionar: trazos por cercanía, el resto por su caja.
function hitSelect(o, p) {
  const tol = 6 / view.s;
  const h = hitStroke(o, p, tol);
  return h === null ? inBox(p, bbox(o), tol) : h;
}

// Para el borrador: más preciso (rectángulos/elipses sin relleno solo por el borde).
function hitErase(o, p) {
  const tol = 8 / view.s;
  const h = hitStroke(o, p, tol);
  if (h !== null) return h;
  const b = bbox(o);
  if (!inBox(p, b, tol)) return false;
  if (o.type === 'rect' && !o.fill) {
    return p.x < b.x + tol || p.x > b.x + b.w - tol || p.y < b.y + tol || p.y > b.y + b.h - tol;
  }
  if (o.type === 'ellipse' && !o.fill) {
    const rx = b.w / 2, ry = b.h / 2;
    if (rx < tol || ry < tol) return true;
    const d = Math.hypot((p.x - b.x - rx) / rx, (p.y - b.y - ry) / ry);
    return Math.abs(d - 1) * Math.min(rx, ry) <= tol;
  }
  return true;
}

function moveObj(o, dx, dy) {
  switch (o.type) {
    case 'path': return { ...o, pts: o.pts.map(([x, y]) => [x + dx, y + dy]) };
    case 'line': case 'arrow': return { ...o, x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy };
    default: return { ...o, x: o.x + dx, y: o.y + dy };
  }
}

function scaleObj(o, bb, nb) {
  const sx = bb.w ? nb.w / bb.w : 1, sy = bb.h ? nb.h / bb.h : 1;
  const fx = (x) => nb.x + (x - bb.x) * sx, fy = (y) => nb.y + (y - bb.y) * sy;
  switch (o.type) {
    case 'path': return { ...o, pts: o.pts.map(([x, y]) => [fx(x), fy(y)]) };
    case 'line': case 'arrow': return { ...o, x1: fx(o.x1), y1: fy(o.y1), x2: fx(o.x2), y2: fy(o.y2) };
    case 'text': return { ...o, x: fx(o.x), y: fy(o.y), size: Math.max(6, o.size * sy) };
    case 'file': return { ...o, x: fx(o.x), y: fy(o.y) };
    default: return { ...o, x: fx(o.x), y: fy(o.y), w: o.w * sx, h: o.h * sy };
  }
}

const sorted = () => [...objects.values()].sort((a, b) => a.z - b.z);

function topHit(p) {
  const list = sorted();
  for (let i = list.length - 1; i >= 0; i--) if (hitSelect(list[i], p)) return list[i];
  return null;
}

/* ---------------------------- dibujo ---------------------------- */
let drawQueued = false;
function requestDraw() {
  if (!drawQueued) { drawQueued = true; requestAnimationFrame(draw); }
}

function drawObj(c, o) {
  c.save();
  c.strokeStyle = c.fillStyle = o.color;
  c.lineWidth = (o.type === 'rect' || o.type === 'ellipse' ? o.sw : o.w) || 2;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  switch (o.type) {
    case 'path': {
      c.globalAlpha = o.a || 1;
      const p = o.pts;
      if (p.length === 1) {
        c.beginPath(); c.arc(p[0][0], p[0][1], o.w / 2, 0, Math.PI * 2); c.fill();
        break;
      }
      c.beginPath();
      c.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length - 1; i++) {
        const mx = (p[i][0] + p[i + 1][0]) / 2, my = (p[i][1] + p[i + 1][1]) / 2;
        c.quadraticCurveTo(p[i][0], p[i][1], mx, my);
      }
      c.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
      c.stroke();
      break;
    }
    case 'line': case 'arrow': {
      c.beginPath(); c.moveTo(o.x1, o.y1); c.lineTo(o.x2, o.y2); c.stroke();
      if (o.type === 'arrow') {
        const a = Math.atan2(o.y2 - o.y1, o.x2 - o.x1), L = Math.max(12, o.w * 3.5);
        c.beginPath();
        c.moveTo(o.x2 - L * Math.cos(a - 0.45), o.y2 - L * Math.sin(a - 0.45));
        c.lineTo(o.x2, o.y2);
        c.lineTo(o.x2 - L * Math.cos(a + 0.45), o.y2 - L * Math.sin(a + 0.45));
        c.stroke();
      }
      break;
    }
    case 'rect': case 'ellipse': {
      const b = normRect(o);
      c.beginPath();
      if (o.type === 'rect') c.rect(b.x, b.y, b.w, b.h);
      else c.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
      if (o.fill) { c.globalAlpha = 0.25; c.fill(); c.globalAlpha = 1; }
      c.stroke();
      break;
    }
    case 'text': {
      c.font = `${o.size}px ${FONT}`;
      c.textBaseline = 'top';
      const lines = (o.text || '').split('\n');
      lines.forEach((l, i) => c.fillText(l, o.x, o.y + i * o.size * LINE_H + o.size * (LINE_H - 1) / 2));
      break;
    }
    case 'image': {
      const im = getImg(o.src);
      const b = normRect(o);
      if (im) c.drawImage(im, b.x, b.y, b.w, b.h);
      else { c.fillStyle = '#eee'; c.fillRect(b.x, b.y, b.w, b.h); }
      break;
    }
    case 'file': drawFileCard(c, o); break;
  }
  c.restore();
}

function fmtSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

function fitText(c, t, max) {
  if (c.measureText(t).width <= max) return t;
  while (t.length > 1 && c.measureText(t + '…').width > max) t = t.slice(0, -1);
  return t + '…';
}

function rrect(c, x, y, w, h, r) {
  c.beginPath();
  if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h);
}

function drawFileCard(c, o) {
  const { x, y, w, h } = o;
  const ready = blobs.has(o.bid);
  let state = `${fmtSize(o.size)} · doble clic para descargar`;
  if (!ready) {
    const rx = net.rx.get(o.bid);
    state = `${fmtSize(o.size)} · recibiendo… ${rx ? Math.round(rx.got / rx.n * 100) + '%' : ''}`;
  } else if (net.upProgress.has(o.bid)) {
    state = `${fmtSize(o.size)} · enviando… ${Math.round(net.upProgress.get(o.bid) * 100)}%`;
  }
  c.globalAlpha = 1;
  c.fillStyle = '#fff'; c.strokeStyle = '#d0d0cc'; c.lineWidth = 1.5;
  rrect(c, x, y, w, h, 10); c.fill(); c.stroke();
  const ext = ((o.name.match(/\.([a-z0-9]{1,5})$/i) || [])[1] || 'FILE').toUpperCase();
  c.fillStyle = ready ? '#4a8cff' : '#b9c9e6';
  rrect(c, x + 10, y + 10, 44, h - 20, 6); c.fill();
  c.fillStyle = '#fff'; c.font = `bold 12px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(fitText(c, ext, 40), x + 32, y + h / 2);
  c.textAlign = 'left'; c.textBaseline = 'top';
  c.fillStyle = '#1e1e1e'; c.font = `600 14px ${FONT}`;
  c.fillText(fitText(c, o.name, w - 76), x + 64, y + 13);
  c.fillStyle = '#777'; c.font = `12px ${FONT}`;
  c.fillText(fitText(c, state, w - 76), x + 64, y + 36);
}

function draw() {
  drawQueued = false;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#f7f7f5';
  ctx.fillRect(0, 0, cv.width, cv.height);

  // cuadrícula de puntos
  const g = 24 * view.s * dpr;
  if (g >= 10) {
    ctx.fillStyle = '#d6d6d2';
    const ox = ((-view.x * view.s * dpr) % g + g) % g, oy = ((-view.y * view.s * dpr) % g + g) % g;
    const r = Math.max(1, dpr);
    for (let x = ox; x < cv.width; x += g) for (let y = oy; y < cv.height; y += g) ctx.fillRect(x, y, r, r);
  }

  ctx.setTransform(dpr * view.s, 0, 0, dpr * view.s, -view.x * view.s * dpr, -view.y * view.s * dpr);
  for (const o of sorted()) {
    if (editing && editing.id === o.id) continue;
    drawObj(ctx, o);
  }

  // selección
  const sel = [...selection].map((id) => objects.get(id)).filter(Boolean);
  if (sel.length) {
    const lw = 1 / view.s;
    ctx.lineWidth = lw;
    ctx.strokeStyle = '#4a8cff';
    ctx.setLineDash([4 * lw, 4 * lw]);
    if (sel.length > 1) for (const o of sel) { const b = bbox(o); ctx.strokeRect(b.x, b.y, b.w, b.h); }
    ctx.setLineDash([]);
    const u = unionBox(sel), pad = 4 * lw;
    ctx.strokeRect(u.x - pad, u.y - pad, u.w + pad * 2, u.h + pad * 2);
    const hs = 10 * lw;
    ctx.fillStyle = '#fff';
    ctx.fillRect(u.x + u.w + pad - hs / 2, u.y + u.h + pad - hs / 2, hs, hs);
    ctx.strokeRect(u.x + u.w + pad - hs / 2, u.y + u.h + pad - hs / 2, hs, hs);
  }

  // rectángulo de selección múltiple
  if (drag && drag.kind === 'marquee') {
    const b = normRect(drag.rect);
    ctx.fillStyle = 'rgba(74,140,255,.08)';
    ctx.strokeStyle = '#4a8cff';
    ctx.lineWidth = 1 / view.s;
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
  }

  positionCursors();
}

/* ------------------------ cambios y deshacer ------------------------ */
function applyLocal(id, o) {
  if (o) objects.set(id, o);
  else { objects.delete(id); selection.delete(id); }
}

// Cambios "en vivo" (mientras se arrastra): se envían agrupados cada 40 ms.
const pendingLive = new Set();
let flushT = null;
function live(id) {
  pendingLive.add(id);
  if (!flushT) flushT = setTimeout(flushLive, 40);
  requestDraw();
}
function flushLive() {
  flushT = null;
  if (!pendingLive.size) return;
  const ops = [...pendingLive].map((id) => ({ id, o: objects.get(id) || null }));
  pendingLive.clear();
  send({ t: 'ops', ops });
}

// Cambio definitivo: se aplica, se envía y queda en el historial de deshacer.
function commit(changes, record = true) {
  if (!changes.length) return;
  for (const c of changes) { pendingLive.delete(c.id); applyLocal(c.id, c.after); }
  send({ t: 'ops', ops: changes.map((c) => ({ id: c.id, o: c.after })) });
  if (record) { undoStack.push(changes); redoStack.length = 0; if (undoStack.length > 200) undoStack.shift(); }
  updateButtons();
  requestDraw();
}

function undo() {
  finishEdit();
  const ch = undoStack.pop();
  if (!ch) return;
  commit(ch.map((c) => ({ id: c.id, before: c.after, after: c.before })), false);
  redoStack.push(ch);
  updateButtons();
}
function redo() {
  finishEdit();
  const ch = redoStack.pop();
  if (!ch) return;
  commit(ch, false);
  undoStack.push(ch);
  updateButtons();
}

function deleteSelection() {
  const ch = [...selection].filter((id) => objects.has(id)).map((id) => ({ id, before: objects.get(id), after: null }));
  selection.clear();
  commit(ch);
}

function clearAll() {
  if (!objects.size) return;
  if (!confirm('¿Borrar todo el contenido de la pizarra para todos?')) return;
  const ch = [...objects.values()].map((o) => ({ id: o.id, before: o, after: null }));
  selection.clear();
  commit(ch);
}

function updateButtons() {
  $('#btnUndo').disabled = !undoStack.length;
  $('#btnRedo').disabled = !redoStack.length;
  $('#btnDelete').disabled = !selection.size;
}

/* ------------------------------ puntero ------------------------------ */
const pointers = new Map();
let pinch = null;

cv.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) { cancelDrag(); startPinch(); return; }
  if (pointers.size > 2) return;
  cv.setPointerCapture(e.pointerId);

  const p = toWorld(e.clientX, e.clientY);
  mouseWorld = p;

  if (editing) {
    finishEdit();
    if (tool === 'text') return;
  }

  if (e.button === 1 || tool === 'hand' || spaceDown) {
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    cv.style.cursor = 'grabbing';
    return;
  }
  if (e.button === 2) return;

  switch (tool) {
    case 'select': return selectDown(e, p);
    case 'pen': case 'marker': {
      const o = {
        id: rid(), type: 'path', z: newZ(), color,
        w: tool === 'marker' ? width * 4 : width, a: tool === 'marker' ? 0.35 : 1,
        pts: [[r1(p.x), r1(p.y)]],
      };
      applyLocal(o.id, o);
      drag = { kind: 'draw', id: o.id };
      live(o.id);
      return;
    }
    case 'line': case 'arrow': {
      const o = { id: rid(), type: tool, z: newZ(), color, w: width, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      applyLocal(o.id, o);
      drag = { kind: 'shape', id: o.id, start: p };
      return;
    }
    case 'rect': case 'ellipse': {
      // w/h = tamaño de la caja, sw = grosor del trazo
      const o = { id: rid(), type: tool, z: newZ(), color, sw: width, fill, x: p.x, y: p.y, w: 0, h: 0 };
      applyLocal(o.id, o);
      drag = { kind: 'shape', id: o.id, start: p };
      return;
    }
    case 'text': {
      const hit = topHit(p);
      if (hit && hit.type === 'text') startEdit(hit);
      else startEdit(null, p);
      return;
    }
    case 'eraser':
      drag = { kind: 'erase', erased: new Map() };
      eraseAt(p);
      return;
  }
});

const r1 = (v) => Math.round(v * 10) / 10;

function selectDown(e, p) {
  // ¿agarró la esquina para cambiar tamaño?
  if (selection.size) {
    const sel = [...selection].map((id) => objects.get(id)).filter(Boolean);
    const u = unionBox(sel), pad = 4 / view.s;
    const hs = toScreen(u.x + u.w + pad, u.y + u.h + pad);
    if (Math.hypot(e.clientX - hs.x, e.clientY - hs.y) <= 10) {
      const keep = e.shiftKey || sel.some((o) => o.type === 'text' || o.type === 'image');
      drag = { kind: 'resize', bb: u, keep, orig: new Map(sel.map((o) => [o.id, o])) };
      return;
    }
  }
  const hit = topHit(p);
  if (hit) {
    if (e.shiftKey) {
      if (selection.has(hit.id)) selection.delete(hit.id); else selection.add(hit.id);
    } else if (!selection.has(hit.id)) {
      selection = new Set([hit.id]);
    }
    const orig = new Map([...selection].map((id) => [id, objects.get(id)]).filter((x) => x[1]));
    drag = { kind: 'move', start: p, orig, moved: false };
  } else {
    if (!e.shiftKey) selection.clear();
    drag = { kind: 'marquee', rect: { x: p.x, y: p.y, w: 0, h: 0 }, base: new Set(selection) };
  }
  updateButtons();
  requestDraw();
}

window.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch) { updatePinch(); return; }
  const p = toWorld(e.clientX, e.clientY);
  mouseWorld = p;
  sendCursor(p);
  if (!drag) { hoverCursor(p); return; }

  switch (drag.kind) {
    case 'pan':
      view.x = drag.vx - (e.clientX - drag.sx) / view.s;
      view.y = drag.vy - (e.clientY - drag.sy) / view.s;
      if (editing) placeEditor();
      requestDraw();
      break;
    case 'draw': {
      const o = objects.get(drag.id);
      if (!o) { drag = null; break; }
      const last = o.pts[o.pts.length - 1];
      if (Math.hypot(p.x - last[0], p.y - last[1]) * view.s < 1.5) break;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs) {
        const q = toWorld(ev.clientX, ev.clientY);
        o.pts.push([r1(q.x), r1(q.y)]);
      }
      live(o.id);
      break;
    }
    case 'shape': {
      const o = objects.get(drag.id);
      if (!o) { drag = null; break; }
      let n;
      if (o.type === 'line' || o.type === 'arrow') {
        let x2 = p.x, y2 = p.y;
        if (e.shiftKey) { // ángulos de 45°
          const a = Math.round(Math.atan2(y2 - o.y1, x2 - o.x1) / (Math.PI / 4)) * (Math.PI / 4);
          const d = Math.hypot(x2 - o.x1, y2 - o.y1);
          x2 = o.x1 + d * Math.cos(a); y2 = o.y1 + d * Math.sin(a);
        }
        n = { ...o, x2, y2 };
      } else {
        let w = p.x - drag.start.x, h = p.y - drag.start.y;
        if (e.shiftKey) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
        n = { ...o, w, h };
      }
      objects.set(o.id, n);
      live(o.id);
      break;
    }
    case 'move': {
      const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * view.s < 3) break;
      drag.moved = true;
      for (const [id, o] of drag.orig) { objects.set(id, moveObj(o, dx, dy)); live(id); }
      break;
    }
    case 'resize': {
      const bb = drag.bb;
      let w = Math.max(8 / view.s, p.x - bb.x), h = Math.max(8 / view.s, p.y - bb.y);
      if (drag.keep && bb.w && bb.h) { const k = Math.max(w / bb.w, h / bb.h); w = bb.w * k; h = bb.h * k; }
      const nb = { x: bb.x, y: bb.y, w, h };
      for (const [id, o] of drag.orig) { objects.set(id, scaleObj(o, bb, nb)); live(id); }
      break;
    }
    case 'marquee': {
      drag.rect.w = p.x - drag.rect.x;
      drag.rect.h = p.y - drag.rect.y;
      const r = normRect(drag.rect);
      selection = new Set(drag.base);
      for (const o of objects.values()) {
        const b = bbox(o);
        if (b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h) selection.add(o.id);
      }
      updateButtons();
      requestDraw();
      break;
    }
    case 'erase': eraseAt(p); break;
  }
});

window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);

function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; return; }
  if (!drag) return;
  const d = drag;
  drag = null;
  switch (d.kind) {
    case 'pan': hoverCursor(mouseWorld); break;
    case 'draw': {
      const o = objects.get(d.id);
      if (o) commit([{ id: o.id, before: null, after: o }]);
      break;
    }
    case 'shape': {
      let o = objects.get(d.id);
      if (!o) break;
      const tiny = (o.type === 'line' || o.type === 'arrow')
        ? Math.hypot(o.x2 - o.x1, o.y2 - o.y1) * view.s < 3
        : Math.abs(o.w) * view.s < 3 && Math.abs(o.h) * view.s < 3;
      if (tiny) { applyLocal(o.id, null); send({ t: 'ops', ops: [{ id: o.id, o: null }] }); requestDraw(); break; }
      if (o.type === 'rect' || o.type === 'ellipse') {
        const b = normRect(o);
        o = { ...o, x: b.x, y: b.y, w: b.w, h: b.h };
      }
      commit([{ id: o.id, before: null, after: o }]);
      break;
    }
    case 'move':
    case 'resize': {
      if (d.kind === 'move' && !d.moved) break;
      commit([...d.orig].map(([id, before]) => ({ id, before, after: objects.get(id) || null })));
      break;
    }
    case 'marquee': requestDraw(); break;
    case 'erase':
      if (d.erased.size) commit([...d.erased].map(([id, before]) => ({ id, before, after: null })));
      break;
  }
}

function cancelDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.kind === 'draw' || d.kind === 'shape') {
    applyLocal(d.id, null);
    send({ t: 'ops', ops: [{ id: d.id, o: null }] });
  } else if (d.kind === 'move' || d.kind === 'resize') {
    for (const [id, o] of d.orig) { objects.set(id, o); live(id); }
  } else if (d.kind === 'erase') {
    for (const [id, o] of d.erased) { objects.set(id, o); live(id); }
  }
  requestDraw();
}

function eraseAt(p) {
  for (const o of [...objects.values()]) {
    if (hitErase(o, p)) {
      drag.erased.set(o.id, o);
      applyLocal(o.id, null);
      pendingLive.add(o.id);
      live(o.id);
    }
  }
}

function hoverCursor(p) {
  const map = { select: 'default', hand: 'grab', pen: 'crosshair', marker: 'crosshair', line: 'crosshair', arrow: 'crosshair', rect: 'crosshair', ellipse: 'crosshair', text: 'text', eraser: 'cell' };
  let c = spaceDown ? 'grab' : map[tool];
  if (tool === 'select' && !spaceDown) {
    if (selection.size) {
      const sel = [...selection].map((id) => objects.get(id)).filter(Boolean);
      if (sel.length) {
        const u = unionBox(sel), pad = 4 / view.s;
        const hs = toScreen(u.x + u.w + pad, u.y + u.h + pad), s = toScreen(p.x, p.y);
        if (Math.hypot(s.x - hs.x, s.y - hs.y) <= 10) c = 'nwse-resize';
      }
    }
    if (c === 'default' && topHit(p)) c = 'move';
  }
  cv.style.cursor = c;
}

function startPinch() {
  const [a, b] = [...pointers.values()];
  pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: view.s, mid: toWorld((a.x + b.x) / 2, (a.y + b.y) / 2) };
}
function updatePinch() {
  const [a, b] = [...pointers.values()];
  if (!b) return;
  const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  view.s = clamp(pinch.s * d / pinch.d, 0.1, 8);
  view.x = pinch.mid.x - mx / view.s;
  view.y = pinch.mid.y - my / view.s;
  $('#zoomReset').textContent = Math.round(view.s * 100) + '%';
  requestDraw();
}

// Rueda: desplaza. Ctrl + rueda (o pellizco en trackpad): zoom.
cv.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    zoomAt(e.clientX, e.clientY, view.s * Math.exp(-e.deltaY * 0.01));
  } else {
    view.x += (e.shiftKey ? e.deltaY : e.deltaX) / view.s;
    view.y += (e.shiftKey ? 0 : e.deltaY) / view.s;
    if (editing) placeEditor();
    requestDraw();
  }
}, { passive: false });

cv.addEventListener('contextmenu', (e) => e.preventDefault());

cv.addEventListener('dblclick', (e) => {
  if (tool !== 'select') return;
  const p = toWorld(e.clientX, e.clientY);
  const hit = topHit(p);
  if (hit && hit.type === 'text') startEdit(hit);
  else if (hit && (hit.type === 'file' || hit.type === 'image')) downloadObj(hit);
  else if (!hit) startEdit(null, p);
});

/* ------------------------------ texto ------------------------------ */
const ed = $('#textEditor');

function startEdit(obj, p) {
  finishEdit();
  if (obj) {
    editing = { id: obj.id, before: obj, isNew: false };
  } else {
    const size = TEXT_SIZES[width] || 24;
    const o = { id: rid(), type: 'text', z: newZ(), color: color === '#ffffff' ? '#1e1e1e' : color, size, text: '', x: p.x, y: p.y - size * 0.6 };
    applyLocal(o.id, o);
    editing = { id: o.id, before: null, isNew: true };
  }
  selection = new Set([editing.id]);
  const o = objects.get(editing.id);
  ed.value = o.text;
  ed.style.display = 'block';
  placeEditor();
  setTimeout(() => { ed.focus(); ed.setSelectionRange(ed.value.length, ed.value.length); }, 0);
  updateButtons();
  requestDraw();
}

function placeEditor() {
  if (!editing) return;
  const o = objects.get(editing.id);
  if (!o) { editing = null; ed.style.display = 'none'; return; }
  const s = toScreen(o.x, o.y), b = textBox(o);
  ed.style.left = s.x + 'px';
  ed.style.top = s.y + 'px';
  ed.style.fontSize = o.size * view.s + 'px';
  ed.style.color = o.color;
  ed.style.width = Math.max(40, b.w * view.s + o.size * view.s) + 'px';
  ed.style.height = b.h * view.s + 4 + 'px';
}

ed.addEventListener('input', () => {
  if (!editing) return;
  const o = objects.get(editing.id);
  if (!o) return;
  objects.set(o.id, { ...o, text: ed.value });
  placeEditor();
  if (ed.value.trim() || !editing.isNew) live(o.id);
});

ed.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); finishEdit(); }
});
ed.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ed) finishEdit(); }, 0));

function finishEdit() {
  if (!editing) return;
  const { id, before, isNew } = editing;
  editing = null;
  ed.style.display = 'none';
  ed.blur();
  const o = objects.get(id);
  if (!o) { requestDraw(); return; }
  if (!o.text.trim()) {
    selection.delete(id);
    if (isNew) { applyLocal(id, null); send({ t: 'ops', ops: [{ id, o: null }] }); requestDraw(); }
    else commit([{ id, before, after: null }]);
    return;
  }
  if (!isNew && before && before.text === o.text) { requestDraw(); return; }
  commit([{ id, before, after: o }]);
}

/* ------------------------ copiar / pegar ------------------------ */
let clip = null;      // { objs, plain }
let pasteCount = 0;
let copyFired = true, pasteFired = true;
const isTyping = () => {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
};

document.addEventListener('copy', (e) => {
  copyFired = true;
  if (isTyping() || !selection.size) return;
  e.preventDefault();
  copySelection(e.clipboardData);
});

document.addEventListener('cut', (e) => {
  copyFired = true;
  if (isTyping() || !selection.size) return;
  e.preventDefault();
  copySelection(e.clipboardData);
  deleteSelection();
});

function copySelection(dt) {
  const objs = sorted().filter((o) => selection.has(o.id));
  const texts = objs.filter((o) => o.type === 'text').map((o) => o.text);
  const plain = texts.length ? texts.join('\n') : `[Pizarra: ${objs.length} elemento(s)]`;
  clip = { objs, plain };
  pasteCount = 0;
  if (dt) {
    dt.setData('text/plain', plain);
    try { dt.setData('application/x-pizarra', JSON.stringify(objs)); } catch (_) { /* no soportado */ }
  }
  toast(`Copiado: ${objs.length} elemento(s)`);
}

document.addEventListener('paste', async (e) => {
  pasteFired = true;
  if (isTyping()) return;
  e.preventDefault();
  const dt = e.clipboardData;
  if (!dt) return;

  // 1) elementos de otra pizarra (otra pestaña o PC del mismo navegador)
  let raw = '';
  try { raw = dt.getData('application/x-pizarra'); } catch (_) { /* nada */ }
  if (raw) { try { pasteObjects(JSON.parse(raw)); return; } catch (_) { /* sigue */ } }

  // 2) imágenes (captura de pantalla, imagen copiada)
  for (const item of dt.items || []) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (item.type.startsWith('image/')) await addImage(f, mouseWorld);
      else await addFile(f, mouseWorld);
      return;
    }
  }

  // 3) texto
  const text = dt.getData('text/plain');
  if (clip && text === clip.plain) { pasteObjects(clip.objs); return; }
  if (text && text.trim()) addText(text.replace(/\r\n/g, '\n'), mouseWorld);
});

function pasteObjects(list) {
  if (!Array.isArray(list) || !list.length) return;
  const bb = unionBox(list);
  pasteCount++;
  const off = 20 * (pasteCount - 1) / view.s;
  const dx = mouseWorld.x - (bb.x + bb.w / 2) + off, dy = mouseWorld.y - (bb.y + bb.h / 2) + off;
  const base = newZ();
  const ch = list.map((o, i) => {
    const n = { ...moveObj(o, dx, dy), id: rid(), z: base + i * 0.001 };
    return { id: n.id, before: null, after: n };
  });
  commit(ch);
  selection = new Set(ch.map((c) => c.id));
  setTool('select');
  updateButtons();
  requestDraw();
}

function duplicate() {
  const objs = sorted().filter((o) => selection.has(o.id));
  if (!objs.length) return;
  const base = newZ();
  const ch = objs.map((o, i) => {
    const n = { ...moveObj(o, 20 / view.s, 20 / view.s), id: rid(), z: base + i * 0.001 };
    return { id: n.id, before: null, after: n };
  });
  commit(ch);
  selection = new Set(ch.map((c) => c.id));
  updateButtons();
}

function addText(text, at) {
  const size = TEXT_SIZES[width] || 24;
  const o = { id: rid(), type: 'text', z: newZ(), color: color === '#ffffff' ? '#1e1e1e' : color, size, text, x: at.x, y: at.y };
  commit([{ id: o.id, before: null, after: o }]);
  selection = new Set([o.id]);
  setTool('select');
}

function shrinkImage(blob) {
  return new Promise((res) => {
    const url = URL.createObjectURL(blob);
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(im.naturalWidth * k));
      c.height = Math.max(1, Math.round(im.naturalHeight * k));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      let src = c.toDataURL('image/webp', 0.85);
      if (!src.startsWith('data:image/webp')) src = c.toDataURL('image/png');
      URL.revokeObjectURL(url);
      res({ src, w: c.width, h: c.height });
    };
    im.onerror = () => { URL.revokeObjectURL(url); res(null); };
    im.src = url;
  });
}

async function addImage(blob, at) {
  if (!blob) return;
  const r = await shrinkImage(blob);
  if (!r) { toast('No se pudo leer la imagen'); return; }
  const max = 600 / view.s;
  const k = Math.min(1, max / Math.max(r.w, r.h));
  const w = r.w * k, h = r.h * k;
  const o = { id: rid(), type: 'image', z: newZ(), src: r.src, x: at.x - w / 2, y: at.y - h / 2, w, h };
  commit([{ id: o.id, before: null, after: o }]);
  selection = new Set([o.id]);
  setTool('select');
}

// Archivos (cualquier tipo): se guardan solo en memoria y se borran al cerrar la sesión.
const MAX_FILE = 10 * 1024 * 1024;
function readDataURL(f) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
}

async function addFile(f, at) {
  if (!f || !net.role) return;
  if (f.size > MAX_FILE) { toast(`"${f.name}" pesa ${fmtSize(f.size)}. El máximo es ${fmtSize(MAX_FILE)}.`); return; }
  let d;
  try { d = await readDataURL(f); } catch (_) { toast('No se pudo leer el archivo'); return; }
  const bid = rid() + rid();
  blobs.set(bid, d);
  const w = 260, h = 64;
  const o = { id: rid(), type: 'file', z: newZ(), bid, by: me.id, name: f.name || 'archivo', size: f.size, mime: f.type || '', x: at.x - w / 2, y: at.y - h / 2, w, h };
  commit([{ id: o.id, before: null, after: o }]);
  sendBlob(bid);
  selection = new Set([o.id]);
  setTool('select');
}

async function addFiles(list, at) {
  let i = 0;
  for (const f of list) {
    const p = { x: at.x + i * 30 / view.s, y: at.y + i * 74 / view.s };
    if (f.type.startsWith('image/')) await addImage(f, p); else await addFile(f, p);
    i++;
  }
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
}

async function downloadObj(o) {
  const d = o.type === 'file' ? blobs.get(o.bid) : o.src;
  if (!d) { toast('El archivo todavía se está recibiendo'); return; }
  const blob = await (await fetch(d)).blob();
  const name = o.name || `imagen-${net.code || 'pizarra'}.${(blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
  saveBlob(blob, name);
}

// arrastrar y soltar archivos e imágenes
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!net.role || !e.dataTransfer || !e.dataTransfer.files.length) return;
  await addFiles([...e.dataTransfer.files], toWorld(e.clientX, e.clientY));
});

/* ------------------------------ teclado ------------------------------ */
const KEYS = { v: 'select', h: 'hand', p: 'pen', m: 'marker', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', e: 'eraser' };

window.addEventListener('keydown', (e) => {
  if (isTyping()) return;
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
  if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
  if (mod && k === 'a') { e.preventDefault(); selection = new Set(objects.keys()); setTool('select'); updateButtons(); requestDraw(); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicate(); return; }
  // Respaldo: si el navegador no dispara los eventos copy/paste, se usa el portapapeles interno.
  if (mod && (k === 'c' || k === 'x') && selection.size) {
    copyFired = false;
    setTimeout(() => {
      if (copyFired) return;
      copySelection(null);
      if (k === 'x') deleteSelection();
    }, 60);
    return;
  }
  if (mod && k === 'v') {
    pasteFired = false;
    setTimeout(() => { if (!pasteFired && clip) pasteObjects(clip.objs); }, 120);
    return;
  }
  if (mod) return;
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
  if (e.key === 'Escape') { selection.clear(); updateButtons(); requestDraw(); return; }
  if (e.key === 'Enter' && selection.size === 1) {
    const o = objects.get([...selection][0]);
    if (o && o.type === 'text') { e.preventDefault(); startEdit(o); }
    return;
  }
  if (e.key === ' ') { if (!spaceDown) { spaceDown = true; cv.style.cursor = 'grab'; } e.preventDefault(); return; }
  if (e.key.startsWith('Arrow') && selection.size) {
    e.preventDefault();
    const st = (e.shiftKey ? 10 : 1) / view.s;
    const dx = e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0;
    const dy = e.key === 'ArrowUp' ? -st : e.key === 'ArrowDown' ? st : 0;
    commit([...selection].filter((id) => objects.has(id)).map((id) => ({ id, before: objects.get(id), after: moveObj(objects.get(id), dx, dy) })));
    return;
  }
  if (KEYS[k]) setTool(KEYS[k]);
});
window.addEventListener('keyup', (e) => {
  if (e.key === ' ') { spaceDown = false; hoverCursor(mouseWorld); }
});

/* --------------------------- barra de herramientas --------------------------- */
function setTool(t) {
  if (tool !== t && editing) finishEdit();
  tool = t;
  if (t !== 'select') { selection.clear(); updateButtons(); }
  document.querySelectorAll('.tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  hoverCursor(mouseWorld);
  requestDraw();
}
document.querySelectorAll('.tool[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

// Al cambiar color/grosor con algo seleccionado, se aplica a la selección.
function restyleSelection(fn) {
  const ch = [];
  for (const id of selection) {
    const o = objects.get(id);
    if (!o || o.type === 'image' || o.type === 'file') continue;
    const n = fn(o);
    if (n) ch.push({ id, before: o, after: n });
  }
  commit(ch);
}

function setColor(c) {
  color = c;
  $('#colorPicker').value = c;
  document.querySelectorAll('.sw').forEach((s) => s.classList.toggle('active', s.dataset.c === c));
  if (selection.size) restyleSelection((o) => ({ ...o, color: c }));
}
function setWidth(w) {
  width = w;
  document.querySelectorAll('.wd').forEach((s) => s.classList.toggle('active', +s.dataset.w === w));
  if (selection.size) restyleSelection((o) => {
    if (o.type === 'text') return { ...o, size: TEXT_SIZES[w] };
    if (o.type === 'path') return { ...o, w: o.a < 1 ? w * 4 : w };
    if (o.type === 'rect' || o.type === 'ellipse') return { ...o, sw: w };
    return { ...o, w };
  });
}

const swc = $('#swatches');
COLORS.forEach((c) => {
  const s = document.createElement('button');
  s.className = 'sw'; s.dataset.c = c; s.style.background = c; s.title = c;
  s.onclick = () => setColor(c);
  swc.appendChild(s);
});
$('#colorPicker').addEventListener('input', (e) => setColor(e.target.value));

const wdc = $('#widths');
WIDTHS.forEach((w) => {
  const b = document.createElement('button');
  b.className = 'wd'; b.dataset.w = w; b.title = 'Grosor ' + w;
  const i = document.createElement('i');
  i.style.width = i.style.height = Math.min(18, w + 2) + 'px';
  b.appendChild(i);
  b.onclick = () => setWidth(w);
  wdc.appendChild(b);
});

$('#fillToggle').addEventListener('change', (e) => {
  fill = e.target.checked;
  if (selection.size) restyleSelection((o) => (o.type === 'rect' || o.type === 'ellipse') ? { ...o, fill } : null);
});

$('#btnUndo').onclick = undo;
$('#btnRedo').onclick = redo;
$('#btnDelete').onclick = deleteSelection;
$('#btnClear').onclick = clearAll;
$('#btnExport').onclick = exportPNG;
$('#btnImage').onclick = () => $('#fileInput').click();
$('#btnFile').onclick = () => $('#anyFileInput').click();
$('#anyFileInput').addEventListener('change', async (e) => {
  const list = [...e.target.files];
  e.target.value = '';
  await addFiles(list, toWorld(innerWidth / 2, innerHeight / 2));
});
$('#fileInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) await addImage(f, toWorld(innerWidth / 2, innerHeight / 2));
});
$('#zoomIn').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, view.s * 1.25);
$('#zoomOut').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, view.s / 1.25);
$('#zoomReset').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 1);

// 💾: con una imagen o un archivo seleccionado lo descarga tal cual; si no, guarda la pizarra
// (o lo seleccionado) como PNG.
function exportPNG() {
  const sel = sorted().filter((o) => selection.has(o.id));
  if (sel.length === 1 && (sel[0].type === 'image' || sel[0].type === 'file')) { downloadObj(sel[0]); return; }
  const all = sel.length ? sel : sorted();
  if (!all.length) { toast('La pizarra está vacía'); return; }
  const bb = unionBox(all), pad = 40;
  const W = bb.w + pad * 2, H = bb.h + pad * 2;
  // los navegadores fallan con lienzos enormes: se limita el tamaño
  const sc = Math.min(2, 8000 / Math.max(W, H), Math.sqrt(16e6 / (W * H)));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(W * sc));
  c.height = Math.max(1, Math.ceil(H * sc));
  const x = c.getContext('2d');
  x.fillStyle = '#fff';
  x.fillRect(0, 0, c.width, c.height);
  x.setTransform(sc, 0, 0, sc, (pad - bb.x) * sc, (pad - bb.y) * sc);
  all.forEach((o) => drawObj(x, o));
  c.toBlob((b) => {
    if (!b) { toast('No se pudo generar la imagen'); return; }
    saveBlob(b, `pizarra-${net.code || 'local'}.png`);
    toast('Descargando PNG…');
  }, 'image/png');
}


/* ------------------------------ acceso ------------------------------ */
// Código de acceso (solo lo conoce el desarrollador). Se guarda como hash SHA-256.
const ACCESS_HASH = 'a2c0856afb1ddcc303bd7be6d29786e589f07ba03156d5b750312b63a2b56a23';
const SESSION_MAX = 12 * 60 * 60 * 1000; // 12 horas
let accessCode = null; // solo en memoria, para derivar la clave del tablero

async function sha256(t) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------ red (MQTT por WebSocket) ------------------------------ */
/*
  Todos los participantes se conectan a un servidor MQTT público por WebSocket seguro (puerto web),
  que pasa los firewalls donde WebRTC se bloquea. Cada tablero usa un canal propio cuyo nombre y
  clave de cifrado (AES-GCM) salen del código de acceso + el código del tablero: sin el código de
  acceso no se puede leer ni escribir nada. El servidor solo reenvía mensajes cifrados; no guarda nada.
*/
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const CHUNK = 60000;
const enc = (s) => new TextEncoder().encode(s);

const net = {
  role: null,          // 'host' | 'client' | null
  code: null,
  client: null,        // conexión MQTT
  topic: null,
  key: null,
  hostId: null,
  peers: new Map(),    // anfitrión: id -> { user, last }
  lastHost: 0,
  hostAway: false,     // participante: el anfitrión no responde (pestaña minimizada, red…)
  lastSyncAsk: 0,
  expires: 0,
  ready: false,
  queue: [],
  chunks: new Map(),
  onInit: null,
  syncWait: false,
  sending: new Set(),    // archivos que se están enviando
  upProgress: new Map(), // bid -> avance del envío (0..1)
  rxSeen: new Map(),     // bid -> última vez que llegó un trozo
  rx: new Map(),         // bid -> { n, parts, got }: archivos a medio recibir
  endBytes: null,      // aviso de "fin" ya cifrado, para enviarlo al cerrar la pestaña
};

async function deriveRoom(code) {
  const th = await sha256('pizarra-topic:' + accessCode + ':' + code);
  const kb = await crypto.subtle.digest('SHA-256', enc('pizarra-key:' + accessCode + ':' + code));
  const key = await crypto.subtle.importKey('raw', kb, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { topic: 'pzr-colab-v2/' + th.slice(0, 32), key };
}

async function encryptStr(s, key = net.key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc(s)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return out;
}

async function decryptMsg(buf) {
  const u = new Uint8Array(buf);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, net.key, u.slice(12));
  return JSON.parse(new TextDecoder().decode(pt));
}

// Dos colas de envío: una rápida (trazos, cursores, avisos) y otra para lo pesado (archivos y la
// pizarra completa). Lo pesado va en trozos con pocos trozos "en vuelo" a la vez, esperando la
// confirmación del servidor: los servidores públicos cortan la conexión si se les envía todo de golpe.
let sendChain = Promise.resolve();
let bulkChain = Promise.resolve();
const WINDOW = 4; // trozos enviados a la vez sin esperar confirmación

function send(msg) {
  const c = net.client, key = net.key, topic = net.topic;
  if (!c || !key) return Promise.resolve();
  msg.f = me.id;
  const s = JSON.stringify(msg);
  if (msg.t !== 'init' && s.length <= CHUNK) {
    const qos = msg.t === 'cursor' || msg.t === 'ping' ? 0 : 1;
    sendChain = sendChain.then(async () => {
      const b = await encryptStr(s, key);
      if (c.connected) c.publish(topic, b, { qos });
    }).catch((e) => console.warn('envío', e));
    return sendChain;
  }
  const n = Math.ceil(s.length / CHUNK), id = rid();
  const parts = n === 1 ? [s] : Array.from({ length: n }, (_, i) => JSON.stringify({ f: me.id, t: 'chunk', id, i, n, d: s.slice(i * CHUNK, (i + 1) * CHUNK) }));
  bulkChain = bulkChain.then(() => pump(c, key, topic, parts)).catch((e) => console.warn('envío', e));
  return bulkChain;
}

// Publica una lista de trozos con control de flujo. onEach(k) se llama al confirmarse cada uno.
async function pump(c, key, topic, parts, onEach) {
  const publishOne = async (p, k) => {
    const b = await encryptStr(p, key);
    // si se cortó la conexión, espera a que vuelva (hasta 60 s)
    for (let w = 0; !c.connected && w < 120; w++) await sleep(500);
    if (!c.connected || net.client !== c) throw new Error('sin conexión');
    await new Promise((res) => {
      const t = setTimeout(res, 15000);
      c.publish(topic, b, { qos: 1 }, () => { clearTimeout(t); res(); });
    });
    if (onEach) onEach(k);
  };
  for (let k = 0; k < parts.length; k += WINDOW) {
    if (net.client !== c) return; // la sesión terminó
    await Promise.all(parts.slice(k, k + WINDOW).map((p, j) => publishOne(p, k + j)));
  }
}

// Envía un archivo, o solo los trozos indicados en "only" (los que a alguien le faltan).
function sendBlob(bid, only) {
  const d = blobs.get(bid);
  if (!d || net.sending.has(bid) || !net.client) return;
  const n = Math.ceil(d.length / CHUNK);
  const idx = Array.isArray(only) && only.length ? [...new Set(only)].filter((i) => i >= 0 && i < n) : [...Array(n).keys()];
  if (!idx.length) return;
  const c = net.client, key = net.key, topic = net.topic;
  const parts = idx.map((i) => JSON.stringify({ f: me.id, t: 'bchunk', bid, i, n, d: d.slice(i * CHUNK, (i + 1) * CHUNK) }));
  net.sending.add(bid);
  net.upProgress.set(bid, 0);
  let done = 0;
  bulkChain = bulkChain
    .then(() => pump(c, key, topic, parts, () => { net.upProgress.set(bid, ++done / parts.length); requestDraw(); }))
    .catch((e) => console.warn('envío archivo', e))
    .finally(() => { net.sending.delete(bid); net.upProgress.delete(bid); requestDraw(); });
}

// Pide lo que falta: archivos enteros (si recién te uniste) o solo los trozos perdidos.
let lastNeed = 0;
function requestMissing() {
  if (!net.role || (net.role === 'client' && !net.ready)) return;
  const now = Date.now();
  if (now - lastNeed < 4000) return;
  const items = [];
  for (const b of new Set([...objects.values()].filter((o) => o.type === 'file' && !blobs.has(o.bid)).map((o) => o.bid))) {
    if (net.rxSeen.get(b) > now - 5000) continue; // está llegando: no interrumpir
    const r = net.rx.get(b);
    const miss = r ? [...Array(r.n).keys()].filter((i) => r.parts[i] === undefined) : null;
    items.push({ bid: b, miss: miss && miss.length > 400 ? null : miss });
  }
  if (!items.length) return;
  lastNeed = now;
  send({ t: 'need', items });
}

let recvChain = Promise.resolve();
function onRaw(_topic, payload) {
  const key = net.key;
  recvChain = recvChain.then(async () => {
    if (net.key !== key) return;
    let m;
    try { m = await decryptMsg(payload); } catch (_) { return; } // no es de este tablero
    handle(m);
  }).catch((e) => console.warn('recepción', e));
}

function handle(m) {
  if (!m || m.f === me.id) return;
  if (m.t === 'chunk') {
    let c = net.chunks.get(m.id);
    if (!c) { c = { n: m.n, parts: [], got: 0 }; net.chunks.set(m.id, c); }
    if (c.parts[m.i] === undefined) { c.parts[m.i] = m.d; c.got++; }
    if (c.got === c.n) { net.chunks.delete(m.id); try { handle(JSON.parse(c.parts.join(''))); } catch (_) { /* nada */ } }
    return;
  }
  if (m.t === 'bchunk') {
    // trozo de archivo: los reenvíos se suman a lo ya recibido
    if (!m.bid || blobs.has(m.bid) || typeof m.d !== 'string') return;
    let r = net.rx.get(m.bid);
    if (!r || r.n !== m.n) { r = { n: m.n, parts: [], got: 0 }; net.rx.set(m.bid, r); }
    if (r.parts[m.i] === undefined) { r.parts[m.i] = m.d; r.got++; }
    net.rxSeen.set(m.bid, Date.now());
    if (r.got === r.n) { blobs.set(m.bid, r.parts.join('')); net.rx.delete(m.bid); }
    requestDraw();
    return;
  }
  if (m.t === 'need') {
    // responde quien subió el archivo; si ya no está, el anfitrión
    for (const it of m.items || []) {
      if (!it || !blobs.has(it.bid)) continue;
      const o = [...objects.values()].find((x) => x.bid === it.bid);
      const uploader = o && o.by;
      const uploaderHere = uploader && (uploader === net.hostId || net.peers.has(uploader));
      if (uploader === me.id || (net.role === 'host' && !uploaderHere)) sendBlob(it.bid, it.miss);
    }
    return;
  }
  if (net.role === 'host') {
    switch (m.t) {
      case 'hello':
        net.peers.set(m.f, { user: m.user, last: Date.now() });
        sendInit(m.f);
        broadcastPeers();
        toast(`${m.user && m.user.name || 'Alguien'} se unió`);
        break;
      case 'sync':
        net.peers.set(m.f, { user: m.user || (net.peers.get(m.f) || {}).user, last: Date.now() });
        sendInit(m.f);
        broadcastPeers();
        break;
      case 'ping': {
        const p = net.peers.get(m.f);
        if (p) p.last = Date.now();
        else if (m.user) { net.peers.set(m.f, { user: m.user, last: Date.now() }); broadcastPeers(); } // volvió tras un corte
        break;
      }
      case 'bye': dropPeer(m.f); break;
      case 'ops': applyRemoteOps(m.ops); break;
      case 'cursor': showCursor(m); break;
    }
  } else if (net.role === 'client') {
    if (m.f === net.hostId && !(m.t === 'end' && m.reason === 'lost')) {
      net.lastHost = Date.now();
      if (net.hostAway && net.ready) {
        // el anfitrión volvió: se pide el contenido por si hubo cambios mientras tanto
        net.hostAway = false;
        setStatus('ok', 'Conectado');
        if (m.t !== 'init') resync(false);
      }
    }
    switch (m.t) {
      case 'init':
        if (net.ready) { if (m.to === me.id || m.to === '*') applySnapshot(m); break; }
        if (m.to !== me.id) break;
        net.hostId = m.f;
        net.lastHost = Date.now();
        objects.clear();
        for (const o of m.objects || []) objects.set(o.id, o);
        for (const [b, d] of m.blobs || []) blobs.set(b, d);
        for (const ops of net.queue) applyRemoteOps(ops);
        net.queue = [];
        net.ready = true;
        net.expires = m.expires || 0;
        selection.clear();
        requestDraw();
        if (net.onInit) net.onInit(true);
        break;
      case 'ops': if (net.ready) applyRemoteOps(m.ops); else net.queue.push(m.ops); break;
      case 'peers': if (m.f === net.hostId) renderPeople(m.list); break;
      case 'cursor': showCursor(m); break;
      case 'end':
        if (net.ready && m.f === net.hostId && m.reason === 'lost') {
          // el anfitrión perdió la conexión: se espera a que vuelva, sin cerrar la pizarra
          net.hostAway = true;
          setStatus('wait', 'El anfitrión se desconectó, esperando…');
          break;
        }
        if (net.ready && m.f === net.hostId) endSession(m.reason === 'expired'
          ? 'La sesión llegó a su límite de 12 horas. Se cerró y se borró todo el contenido.'
          : 'El anfitrión finalizó la sesión. Se borró todo el contenido.');
        break;
    }
  }
}

// Estado completo de la pizarra, para quien pide "Actualizar".
function sendInit(to) {
  send({ t: 'init', to, objects: [...objects.values()], expires: net.expires });
}

function applySnapshot(m) {
  net.hostId = m.f;
  net.lastHost = Date.now();
  for (const [b, d] of m.blobs || []) blobs.set(b, d);
  const keep = editing ? objects.get(editing.id) : null;
  objects.clear();
  for (const o of m.objects || []) objects.set(o.id, o);
  if (keep && !objects.has(keep.id)) objects.set(keep.id, keep);
  selection = new Set([...selection].filter((id) => objects.has(id)));
  if (m.expires) net.expires = m.expires;
  updateButtons();
  requestDraw();
  if (net.syncWait) { net.syncWait = false; toast('Pizarra actualizada'); }
}

// Botón 🔄: vuelve a pedir (o a enviar, si eres el anfitrión) todo el contenido sin recargar la página.
function resync(manual) {
  if (!net.role || !net.client) return;
  if (!net.client.connected) {
    setStatus('wait', 'Reconectando…');
    try { net.client.reconnect(); } catch (_) { /* nada */ }
    if (manual) toast('Reconectando…');
    return;
  }
  if (net.role === 'host') {
    sendInit('*');
    broadcastPeers();
    if (manual) toast('Pizarra reenviada a todos');
  } else {
    net.syncWait = manual;
    send({ t: 'sync', user: meInfo() });
    if (manual) setTimeout(() => { if (net.syncWait) { net.syncWait = false; toast('El anfitrión no responde. Inténtalo de nuevo.'); } }, 8000);
  }
}

function onReconnected() {
  if (!net.role) return;
  setStatus('ok', net.role === 'host' ? 'Conectado · anfitrión' : 'Conectado');
  resync(false);
}

function applyRemoteOps(ops) {
  for (const { id, o } of ops || []) {
    if (editing && editing.id === id) continue;
    if (drag && drag.id === id) continue;
    applyLocal(id, o);
  }
  updateButtons();
  requestDraw();
}

function connectBroker(topic, will) {
  return new Promise((resolve, reject) => {
    let i = 0;
    const tryNext = () => {
      if (i >= BROKERS.length) { reject(new Error('sin servidor')); return; }
      const url = BROKERS[i++];
      const c = mqtt.connect(url, {
        protocolVersion: 5, clean: true, keepalive: 20, connectTimeout: 8000, reconnectPeriod: 2000,
        clientId: 'pz_' + rid(), will,
      });
      let ok = false;
      const to = setTimeout(() => { if (!ok) { c.end(true); tryNext(); } }, 9000);
      c.on('error', (e) => console.warn('mqtt', e && e.message));
      c.once('connect', () => {
        ok = true;
        clearTimeout(to);
        c.subscribe(topic, { qos: 1, nl: true }, (err) => {
          if (err) { c.end(true); tryNext(); return; }
          // si se corta y vuelve, se vuelve a suscribir
          c.on('connect', () => c.subscribe(topic, { qos: 1, nl: true }, () => { if (net.client === c) onReconnected(); }));
          c.on('offline', () => { if (net.client === c && net.role) setStatus('wait', 'Reconectando…'); });
          resolve(c);
        });
      });
    };
    tryNext();
  });
}

function resetNet() {
  net.role = null; net.code = null; net.topic = null; net.key = null; net.hostId = null;
  net.peers = new Map(); net.lastHost = 0; net.hostAway = false; net.lastSyncAsk = 0; net.expires = 0; net.ready = false; net.queue = []; net.syncWait = false;
  net.sending = new Set(); net.upProgress = new Map(); net.rxSeen = new Map(); net.rx = new Map();
  net.chunks = new Map(); net.onInit = null; net.endBytes = null;
}

function closeClient(delay = 0) {
  const c = net.client;
  net.client = null;
  if (c) setTimeout(() => { try { c.end(true); } catch (_) { /* nada */ } }, delay);
}

async function createBoard() {
  if (typeof mqtt === 'undefined') { lobbyMsg('No se pudo cargar la librería de conexión. Revisa tu internet y recarga la página.'); return; }
  setStatus('wait', 'Creando…');
  try {
    const code = Array.from({ length: 6 }, () => ALPH[Math.floor(Math.random() * ALPH.length)]).join('');
    const room = await deriveRoom(code);
    resetNet();
    net.code = code; net.topic = room.topic; net.key = room.key;
    net.role = 'host';
    net.expires = Date.now() + SESSION_MAX;
    net.endBytes = await encryptStr(JSON.stringify({ f: me.id, t: 'end', reason: 'host' }));
    // "testamento": si la pestaña del anfitrión se cierra o se cae, el servidor avisa a todos
    const willBytes = await encryptStr(JSON.stringify({ f: me.id, t: 'end', reason: 'lost' }));
    const will = { topic: room.topic, payload: willBytes, qos: 1, retain: false };
    net.client = await connectBroker(room.topic, will);
    net.client.on('message', onRaw);
    objects.clear();
    onConnected();
  } catch (e) {
    console.warn(e);
    closeClient(); resetNet();
    setStatus('err', 'Sin conexión');
    lobbyMsg('No se pudo crear la pizarra. Revisa tu internet e inténtalo de nuevo.');
  }
}

async function joinBoard(code) {
  if (typeof mqtt === 'undefined') { lobbyMsg('No se pudo cargar la librería de conexión. Revisa tu internet y recarga la página.'); return; }
  code = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 6) { lobbyMsg('El código del tablero tiene 6 caracteres.'); return; }
  lobbyMsg('Conectando…', true);
  setStatus('wait', 'Conectando…');
  try {
    const room = await deriveRoom(code);
    closeClient(); resetNet();
    net.code = code; net.topic = room.topic; net.key = room.key;
    net.role = 'client';
    net.client = await connectBroker(room.topic);
    net.client.on('message', onRaw);
    const ok = await new Promise((res) => {
      net.onInit = res;
      send({ t: 'hello', user: meInfo() });
      setTimeout(() => { if (!net.ready) send({ t: 'hello', user: meInfo() }); }, 3000);
      setTimeout(() => res(false), 8000);
    });
    net.onInit = null;
    if (!ok) {
      closeClient(); resetNet();
      setStatus('err', 'No encontrada');
      lobbyMsg(`No hay ninguna pizarra activa con el código ${code}.`);
      return;
    }
    onConnected();
  } catch (e) {
    console.warn(e);
    closeClient(); resetNet();
    setStatus('err', 'Sin conexión');
    lobbyMsg('No se pudo conectar. Revisa tu internet e inténtalo de nuevo.');
  }
}

function dropPeer(id) {
  const p = net.peers.get(id);
  if (!p) return;
  net.peers.delete(id);
  if (p.user) { removeCursor(p.user.id); toast(`${p.user.name} salió`); }
  broadcastPeers();
}

function broadcastPeers() {
  const list = [meInfo(), ...[...net.peers.values()].map((p) => p.user).filter(Boolean)];
  renderPeople(list);
  send({ t: 'peers', list });
  const ids = new Set(list.map((u) => u.id));
  for (const id of [...remoteCursors.keys()]) if (!ids.has(id)) removeCursor(id);
}

// latido, caducidad de 12 horas y cuenta regresiva.
// Corre desde un Worker: el navegador frena los temporizadores de las pestañas
// minimizadas, pero no los de un Worker; así el anfitrión sigue avisando que está.
const HOST_GIVEUP = 30 * 60 * 1000; // sin noticias del anfitrión por 30 min: se cierra
function heartbeat() {
  if (!net.role || (net.role === 'client' && !net.ready)) return;
  if (net.expires && Date.now() >= net.expires) {
    if (net.role === 'host') send({ t: 'end', reason: 'expired' });
    endSession('La sesión llegó a su límite de 12 horas. Se cerró y se borró todo el contenido.');
    return;
  }
  send({ t: 'ping', user: meInfo() });
  requestMissing();
  if (net.role === 'host') {
    const now = Date.now();
    for (const [id, p] of net.peers) if (now - p.last > 15000) dropPeer(id);
  } else {
    const quiet = Date.now() - net.lastHost;
    if (quiet > HOST_GIVEUP) {
      endSession('El anfitrión no volvió en 30 minutos. La sesión terminó.');
      return;
    }
    if (quiet > 15000) net.hostAway = true;
    // mientras no responda, se le pide el contenido cada 10 s; cuando vuelva, contesta
    if (net.hostAway && net.client && net.client.connected && Date.now() - net.lastSyncAsk > 10000) {
      net.lastSyncAsk = Date.now();
      send({ t: 'sync', user: meInfo() });
    }
  }
  if (net.role === 'client' && net.hostAway) setStatus('wait', 'El anfitrión no responde, esperando… (no cierres la pestaña)');
  else setStatus(net.client && net.client.connected ? 'ok' : 'wait',
    net.client && net.client.connected ? (net.role === 'host' ? 'Conectado · anfitrión' : 'Conectado') : 'Reconectando…');
  updateExpiry();
}
(function startHeartbeat() {
  let last = 0;
  const tick = () => { const now = Date.now(); if (now - last < 2500) return; last = now; heartbeat(); };
  try {
    const src = 'setInterval(() => postMessage(0), 3000);';
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = tick;
  } catch (_) { /* sin Worker: solo el temporizador normal */ }
  setInterval(tick, 3000);
  // al volver a la pestaña, se avisa de inmediato
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = 0; tick(); } });
})();

// Cierra la sesión local y borra todo el contenido de esta pantalla.
function endSession(message) {
  if (!net.role) return;
  finishEditSilently();
  drag = null;
  closeClient(400);
  resetNet();
  objects.clear();
  blobs.clear();
  selection.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  pendingLive.clear();
  for (const id of [...remoteCursors.keys()]) removeCursor(id);
  renderPeople([]);
  updateButtons();
  requestDraw();
  history.replaceState(null, '', location.pathname);
  $('#codeChip').textContent = '------';
  $('#expires').textContent = '';
  $('#btnEnd').hidden = true;
  $('#btnSync').hidden = true;
  setStatus('', 'Desconectado');
  showStep('choice');
  lobbyMsg(message, true);
}

function finishEditSilently() {
  if (!editing) return;
  editing = null;
  ed.style.display = 'none';
}

function onConnected() {
  $('#lobby').classList.add('hidden');
  $('#codeChip').textContent = net.code;
  history.replaceState(null, '', location.pathname + '?c=' + net.code);
  setStatus('ok', net.role === 'host' ? 'Conectado · anfitrión' : 'Conectado');
  $('#btnEnd').textContent = net.role === 'host' ? '⏹ Finalizar' : '🚪 Salir';
  $('#btnEnd').hidden = false;
  $('#btnSync').hidden = false;
  if (net.role === 'host') broadcastPeers();
  updateExpiry();
  requestDraw();
}

function updateExpiry() {
  const el = $('#expires');
  if (!net.expires) { el.textContent = ''; return; }
  const ms = Math.max(0, net.expires - Date.now());
  const d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000), m = Math.floor(ms % 3600000 / 60000);
  el.textContent = '⏳ ' + (d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`);
  el.title = 'La sesión se cierra y se borra el ' + new Date(net.expires).toLocaleString();
}

function shareLink() {
  return location.origin + location.pathname + '?c=' + net.code;
}

// Al cerrar o recargar: el navegador pide confirmación al anfitrión.
window.addEventListener('beforeunload', (e) => {
  if (net.role === 'host') { e.preventDefault(); e.returnValue = ''; }
});
window.addEventListener('pagehide', () => {
  const c = net.client;
  if (net.role === 'host' && c && c.connected && net.endBytes) {
    try { c.publish(net.topic, net.endBytes, { qos: 0 }); } catch (_) { /* nada */ }
  }
  if (c) { try { c.end(true); } catch (_) { /* nada */ } }
});

/* -------------------------- cursores remotos -------------------------- */
const remoteCursors = new Map();
let lastCursorSend = 0;

function sendCursor(p) {
  if (!net.role) return;
  const now = Date.now();
  if (now - lastCursorSend < 80) return;
  lastCursorSend = now;
  send({ t: 'cursor', u: me.id, name: me.name, color: me.color, x: r1(p.x), y: r1(p.y) });
}

function showCursor(m) {
  if (m.u === me.id) return;
  let c = remoteCursors.get(m.u);
  if (!c) {
    const el = document.createElement('div');
    el.className = 'rcursor';
    el.innerHTML = `<svg width="18" height="20" viewBox="0 0 18 20"><path d="M1 1l6 17 2.5-7L17 8.5z" fill="${m.color}" stroke="#fff" stroke-width="1.5"/></svg><span style="background:${m.color}"></span>`;
    el.querySelector('span').textContent = m.name || 'Invitado';
    $('#cursors').appendChild(el);
    c = { el };
    remoteCursors.set(m.u, c);
  }
  c.x = m.x; c.y = m.y; c.t = Date.now();
  c.el.style.opacity = 1;
  positionCursors();
}

function positionCursors() {
  const now = Date.now();
  for (const c of remoteCursors.values()) {
    const s = toScreen(c.x, c.y);
    c.el.style.transform = `translate(${s.x}px, ${s.y}px)`;
    if (now - c.t > 8000) c.el.style.opacity = 0;
  }
}
setInterval(positionCursors, 2000);

function removeCursor(id) {
  const c = remoteCursors.get(id);
  if (c) { c.el.remove(); remoteCursors.delete(id); }
}

/* ------------------------------ interfaz ------------------------------ */
function setStatus(kind, text) {
  const s = $('#status');
  s.className = 'status ' + kind;
  s.querySelector('span').textContent = text;
}

function renderPeople(list) {
  const el = $('#people');
  el.innerHTML = '';
  for (const u of list.slice(0, 8)) {
    const a = document.createElement('span');
    a.className = 'av';
    a.style.background = u.color;
    a.textContent = (u.name || '?').trim().slice(0, 1).toUpperCase();
    a.title = u.name + (u.id === me.id ? ' (tú)' : '');
    el.appendChild(a);
  }
  if (list.length > 8) {
    const a = document.createElement('span');
    a.className = 'av'; a.style.background = '#888'; a.textContent = '+' + (list.length - 8);
    el.appendChild(a);
  }
}

let toastT = null;
function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('show'), 2200);
}

async function copyText(t, okMsg) {
  try { await navigator.clipboard.writeText(t); toast(okMsg); }
  catch (_) { prompt('Copia esto:', t); }
}

$('#btnCopyLink').onclick = () => net.code && copyText(shareLink(), 'Enlace copiado. ¡Compártelo!');
$('#codeChip').onclick = () => net.code && copyText(net.code, 'Código copiado');

function lobbyMsg(text, neutral) {
  $('#lobby').classList.remove('hidden');
  const m = $('#lobbyMsg');
  m.style.color = neutral ? '#555' : '';
  m.textContent = text;
}

function showStep(step) {
  $('#lobby').classList.remove('hidden');
  $('#stepGate').hidden = step !== 'gate';
  $('#stepChoice').hidden = step !== 'choice';
  setTimeout(() => step === 'gate' && $('#gateInput').focus(), 0);
}

// Pantalla de acceso: solo un cuadro para el código.
async function tryGate() {
  const v = $('#gateInput').value.trim();
  if (!v) return;
  const token = await sha256('pizarra:' + v);
  if (token !== ACCESS_HASH) {
    const g = $('#gateInput');
    g.value = '';
    g.classList.remove('shake'); void g.offsetWidth; g.classList.add('shake');
    return;
  }
  accessCode = v;
  $('#gateInput').value = '';
  showStep('choice');
  const code = new URLSearchParams(location.search).get('c');
  if (code) $('#codeInput').value = code.toUpperCase();
}
$('#gateInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') tryGate(); });
$('#gateInput').addEventListener('input', (e) => { if (e.target.value.length >= 6) tryGate(); });

$('#btnCreate').onclick = async () => {
  lobbyMsg('Creando pizarra…', true);
  await createBoard();
};
$('#btnJoin').onclick = () => { joinBoard($('#codeInput').value); };
$('#codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnJoin').click(); });
$('#codeInput').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });

$('#btnSync').onclick = () => resync(true);

// Finalizar (anfitrión) o salir (participante), con aviso.
$('#btnEnd').onclick = () => {
  const host = net.role === 'host';
  $('#endTitle').textContent = host ? '¿Finalizar la sesión?' : '¿Salir de la pizarra?';
  $('#endText').textContent = host
    ? 'Si finalizas, la sesión se cierra para todos y se borra todo el contenido de la pizarra. No se podrá recuperar.'
    : 'Saldrás de la pizarra. Los demás podrán seguir trabajando mientras el anfitrión la mantenga abierta.';
  $('#endConfirm').textContent = host ? 'Finalizar y borrar' : 'Salir';
  $('#endModal').classList.remove('hidden');
};
$('#endCancel').onclick = () => $('#endModal').classList.add('hidden');
$('#endConfirm').onclick = () => {
  $('#endModal').classList.add('hidden');
  if (net.role === 'host') {
    send({ t: 'end', reason: 'host' });
    setTimeout(() => endSession('Finalizaste la sesión. Se borró todo el contenido.'), 300);
  } else {
    send({ t: 'bye' });
    setTimeout(() => endSession('Saliste de la pizarra.'), 200);
  }
};

/* ------------------------------ inicio ------------------------------ */
function init() {
  // Limpia datos que guardaba la versión anterior.
  Object.keys(localStorage).filter((k) => k.startsWith('pz:')).forEach((k) => localStorage.removeItem(k));
  resize();
  setColor(COLORS[0]);
  setWidth(4);
  setTool('pen');
  updateButtons();
  showStep('gate');
}
init();
