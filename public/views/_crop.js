// Crop and resize a picture in the browser. The result is saved as a new file; the original is never changed.
import { h, api, put, mount, guard, toast, modal, field, sel } from '../ui.js';

// Recommended sizes. Networks change them; they are guidance.
const SHAPES = [
  ['original', 'Original shape', 'Resize only', 0, 0],
  ['square', 'Square 1:1', 'Instagram, Facebook, LinkedIn', 1080, 1080],
  ['portrait', 'Portrait 4:5', 'Instagram, Facebook feed', 1080, 1350],
  ['story', 'Tall 9:16', 'Stories, Reels, TikTok', 1080, 1920],
  ['pin', 'Pin 2:3', 'Pinterest', 1000, 1500],
  ['link', 'Landscape 1.91:1', 'Link posts, LinkedIn', 1200, 628],
  ['wide', 'Wide 16:9', 'X, YouTube', 1600, 900],
];
export const canCrop = (m) => /^image\/(jpeg|png|webp)$/.test(m.mime);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function cropImage(media, onSaved) {
  const img = new Image();
  img.onload = () => open(media, img, onSaved);
  img.onerror = () => toast('Could not open that picture', true);
  img.src = `/media/${media.id}/x`;
}

function open(media, img, onSaved) {
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const S = { shape: 'square', mode: 'fill', zoom: 1, cx: iw / 2, cy: ih / 2, bg: '#ffffff', width: 0, type: media.mime === 'image/png' ? 'image/png' : 'image/jpeg' };
  const canvas = h('canvas', { class: 'crop-canvas', tabindex: '0', role: 'img', 'aria-label': 'Preview. Drag, or use the arrow keys, to move the picture.' });
  const info = h('div', { class: 'small muted', 'aria-live': 'polite' });
  const shape = () => SHAPES.find((s) => s[0] === S.shape);
  const ratio = () => (S.shape === 'original' ? iw / ih : shape()[3] / shape()[4]);

  // The part of the picture that ends up in the result, in its own pixels. When fitting, it reaches past the edges.
  function frame() {
    const a = ratio();
    const w = S.mode === 'fit' ? Math.max(iw, ih * a) : Math.min(iw, ih * a) / S.zoom;
    const ht = w / a;
    S.cx = w >= iw ? iw / 2 : clamp(S.cx, w / 2, iw - w / 2);
    S.cy = ht >= ih ? ih / 2 : clamp(S.cy, ht / 2, ih - ht / 2);
    return { w, h: ht, x: S.cx - w / 2, y: S.cy - ht / 2 };
  }
  // Never enlarge: that only makes a picture blurry.
  const largest = (f) => Math.max(1, Math.round(S.shape === 'original' ? iw : Math.min(shape()[3], f.w)));
  const outWidth = (f) => clamp(Math.round(S.width) || largest(f), Math.min(50, largest(f)), largest(f));

  function paint(target, width) {
    const f = frame(), height = Math.max(1, Math.round(width / ratio())), k = width / f.w;
    target.width = width; target.height = height;
    const g = target.getContext('2d');
    g.fillStyle = S.bg; g.fillRect(0, 0, width, height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, -f.x * k, -f.y * k, iw * k, ih * k);
  }
  function draw() {
    const f = frame(), w = outWidth(f);
    paint(canvas, Math.max(1, Math.round(Math.min(720, 460 * ratio()))));
    const small = S.shape !== 'original' && largest(f) < shape()[3] * 0.75;
    info.textContent = `Saves as ${w} × ${Math.round(w / ratio())} pixels.${small ? ' This is small for this shape and may look soft.' : ''}`;
    widthIn.placeholder = String(largest(f));
    zoomRow.hidden = S.mode === 'fit' || S.shape === 'original';
    modeRow.hidden = S.shape === 'original';
    bgRow.hidden = S.mode !== 'fit' || S.shape === 'original';
  }

  let drag = null;
  const move = (dx, dy) => { S.cx += dx; S.cy += dy; draw(); };
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (!drag) return; const k = frame().w / canvas.getBoundingClientRect().width; move(-(e.clientX - drag.x) * k, -(e.clientY - drag.y) * k); drag = { x: e.clientX, y: e.clientY }; });
  for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, () => { drag = null; });
  canvas.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) { e.preventDefault(); const step = frame().w * 0.03; move(d[0] * step, d[1] * step); }
  });

  const shapes = h('div', { class: 'crop-shapes', role: 'group', 'aria-label': 'Shape' });
  const drawShapes = () => mount(shapes, SHAPES.map(([k, label, where]) => h('button', { 'aria-pressed': String(S.shape === k), onclick: () => { S.shape = k; S.zoom = 1; S.width = 0; widthIn.value = ''; zoomIn.value = 1; if (k === 'original') S.mode = 'fill'; drawShapes(); draw(); } }, h('b', label), h('span', { class: 'small muted' }, where))));
  const zoomIn = h('input', { type: 'range', min: 1, max: 4, step: 0.02, value: 1, 'aria-label': 'Zoom', oninput: (e) => { S.zoom = +e.target.value; draw(); } });
  const zoomRow = field('Zoom', zoomIn);
  const modeRow = field('Picture', sel([['fill', 'Fill the shape (crops the edges)'], ['fit', 'Show all of it (adds a border)']], 'fill', (v) => { S.mode = v; draw(); }));
  const bgRow = field('Border colour', h('input', { type: 'color', value: S.bg, oninput: (e) => { S.bg = e.target.value; draw(); } }));
  const widthIn = h('input', { type: 'number', min: 50, inputmode: 'numeric', oninput: (e) => { S.width = +e.target.value; draw(); } });
  const typeRow = field('File type', sel([['image/jpeg', 'JPEG (smaller, best for Instagram)'], ['image/png', 'PNG (sharper text and logos)']], S.type, (v) => { S.type = v; }));
  drawShapes();

  async function save() {
    const out = document.createElement('canvas');
    paint(out, outWidth(frame()));
    const blob = await new Promise((done) => out.toBlob(done, S.type, 0.92));
    if (!blob) { toast('This browser could not save the picture', true); return false; }
    const name = `${media.filename.replace(/\.\w+$/, '')}-${S.shape === 'original' ? out.width + 'px' : S.shape}.${S.type === 'image/png' ? 'png' : 'jpg'}`;
    const saved = await guard(() => api('POST', '/media/upload', blob, { raw: true, headers: { 'x-filename': encodeURIComponent(name), 'content-type': 'application/octet-stream' } }));
    if (!saved) return false;
    if (media.alt) { saved.alt = media.alt; await guard(() => put('/r/media/' + saved.id, { alt: media.alt })); }
    toast('Saved as a new file. The original is unchanged.');
    await onSaved?.(saved);
  }

  modal('Crop and resize', h('div', { class: 'crop' },
    h('div', { class: 'crop-view' }, h('div', { class: 'crop-stage' }, canvas), info),
    h('div', {}, shapes, modeRow, bgRow, zoomRow, field('Width in pixels', widthIn, 'Leave blank for the recommended size.'), typeRow)),
  { wide: true, actions: [{ label: 'Cancel' }, { label: 'Save copy', kind: 'primary', run: save }] });
  draw();
}
