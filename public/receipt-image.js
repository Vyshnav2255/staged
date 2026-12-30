// Turns a push receipt's spec (see receipt.js) into a share-ready picture, 1080 wide, drawn
// straight onto a canvas so it looks the same everywhere: the same thermal printout as the paper in
// the panel (the colour lockup, one grid of fixed-width characters in one ink, the green stamp),
// torn at both ends, on a soft backdrop. A weekly statement has a picture of its own (statement-image.js).
import { MARK, COLS, qrMatrix, barcode } from './receipt.js';
import { statementImage, logoImage, word } from './statement-image.js';

const W = 1080, PAPER = 640, TOOTH = 10;
const INK = '#1c1917', GREEN = '#1f9a6a';
// The grid: every character is CW wide and every line LH tall, so the columns line up as printed.
const FS = 22, CW = FS * 0.6, LH = 30, GRID = COLS * CW;
const mono = (w, s = FS) => `${w} ${s}px "Geist Mono", ui-monospace, monospace`;
const sans = (w, s) => `${w} ${s}px Akt, ui-sans-serif, system-ui, sans-serif`;

async function fonts() {
  try { await Promise.all([mono(400), mono(650), '600 36px Akt'].map((f) => document.fonts.load(f))); } catch {}
}
function markImage() {
  const svg = MARK.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace('width="22" height="22"', 'width="240" height="240"');
  return new Promise((ok) => { const img = new Image(); img.onload = () => ok(img); img.onerror = () => ok(null); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); });
}

// A tile of soft speckle, the grain of the paper.
function grain() {
  const t = document.createElement('canvas'); t.width = t.height = 160;
  const g = t.getContext('2d'), img = g.createImageData(160, 160);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random();
    img.data[i] = 105; img.data[i + 1] = 96; img.data[i + 2] = 78; img.data[i + 3] = v > 0.5 ? (v - 0.5) * 34 : 0;
  }
  g.putImageData(img, 0, 0);
  return t;
}
// The same, for the ink: specks where the head printed light. Rubbed out of the print afterwards.
function wear() {
  const t = document.createElement('canvas'); t.width = t.height = 256;
  const g = t.getContext('2d'), img = g.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) { const v = Math.random(); img.data[i + 3] = 20 + v * v * 120; }
  g.putImageData(img, 0, 0);
  return t;
}

async function specImage(s, best) {
  if (s.kind === 'statement') return statementImage(s, best);
  await fonts();
  const mark = await markImage();
  const X0 = (W - PAPER) / 2, X1 = X0 + PAPER, GX = (W - GRID) / 2;
  const rows = [];
  const add = (h, draw) => rows.push({ h, draw });
  // Text is placed one character a cell, so nothing drifts off the grid whatever the font measures.
  const type = (c, str, x, y, sx = 1, sy = 1) => {
    c.save(); c.translate(x, y); c.scale(sx, sy); c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    for (let i = 0; i < str.length; i++) if (str[i] !== ' ') c.fillText(str[i], (i + 0.5) * CW, LH * 0.7);
    c.restore();
  };
  let stampAt = 0;
  for (const ln of s.lines) {
    if (ln.k === 'gap') add(LH / 2, () => {});
    else if (ln.k === 'bars') add(88, (c, y) => { const u = 3.1, x0 = W / 2 - 77 * u; for (const [x, w] of barcode(s.seed)) c.fillRect(x0 + x * u, y + 8, w * u, 70); });
    else if (ln.k === 'side') {
      if (!s.qr) { add(100, (c, y) => { stampAt = y + 50; }); continue; }
      const { n, dark } = qrMatrix(s.qr), px = 4, size = n * px;
      add(Math.max(100, size + 20), (c, y) => {
        stampAt = y + Math.max(100, size + 20) - 36;
        for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (dark(r, q)) c.fillRect(GX + 4 * CW + q * px, y + 8 + r * px, px, px);
        c.font = mono(400);
        s.scan.forEach((t, i) => type(c, t, GX + 4 * CW + size + 2 * CW, y + 8 + i * LH));
      });
    } else if (ln.k === 'total') add(LH * 2, (c, y) => {
      // white on a bar of ink: the characters are knocked out of the bar
      c.fillRect(GX, y, GRID, LH * 2);
      c.save(); c.globalCompositeOperation = 'destination-out'; c.font = mono(650); type(c, ln.s, GX, y, 1, 2); c.restore();
    });
    else add(LH, (c, y) => { c.font = mono(ln.b ? 650 : 400); type(c, ln.s, GX, y); });
  }

  const HEAD = 48 + 72, paperH = rows.reduce((t, r) => t + r.h, 0) + HEAD + 48;
  const H = Math.max(1350, paperH + 300);
  const canvas = document.createElement('canvas');
  const scale = 2;
  canvas.width = W * scale; canvas.height = H * scale;
  const c = canvas.getContext('2d');
  c.scale(scale, scale);

  const bg = c.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#e7e5e4'); bg.addColorStop(1, '#d6d3d1');
  c.fillStyle = bg; c.fillRect(0, 0, W, H);
  const glow = c.createRadialGradient(W / 2, H * 0.18, 40, W / 2, H * 0.3, W * 0.8);
  glow.addColorStop(0, 'rgba(255,255,255,.75)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = glow; c.fillRect(0, 0, W, H);

  const top = Math.round((H - paperH) / 2) - 30;
  c.save();
  c.translate(W / 2, top + paperH / 2); c.rotate(-0.012); c.translate(-W / 2, -(top + paperH / 2));
  // torn at both ends, like a slip cut off a roll
  const shape = () => {
    c.beginPath();
    c.moveTo(X0, top + TOOTH);
    for (let x = X0, up = true; x < X1; x += TOOTH, up = !up) c.lineTo(Math.min(X1, x + TOOTH), top + (up ? 0 : TOOTH));
    c.lineTo(X1, top + paperH - TOOTH);
    for (let x = X1, up = false; x > X0; x -= TOOTH, up = !up) c.lineTo(Math.max(X0, x - TOOTH), top + paperH - (up ? TOOTH : 0));
    c.closePath();
  };
  c.shadowColor = 'rgba(40,36,25,.22)'; c.shadowBlur = 48; c.shadowOffsetY = 22;
  shape(); c.fillStyle = '#fafaf9'; c.fill();
  c.shadowColor = 'transparent';
  // thermal paper: fine grain, faint bands from the roll, a little shading at the edges
  c.save(); shape(); c.clip();
  c.fillStyle = c.createPattern(grain(), 'repeat'); c.fillRect(X0, top, PAPER, paperH);
  c.fillStyle = 'rgba(120,113,108,.035)';
  for (let y = top; y < top + paperH; y += 8) c.fillRect(X0, y, PAPER, 2);
  const edge = c.createLinearGradient(X0, 0, X1, 0);
  edge.addColorStop(0, 'rgba(120,113,108,.09)'); edge.addColorStop(0.07, 'rgba(120,113,108,0)'); edge.addColorStop(0.93, 'rgba(120,113,108,0)'); edge.addColorStop(1, 'rgba(120,113,108,.09)');
  c.fillStyle = edge; c.fillRect(X0, top, PAPER, paperH);
  c.restore();
  // the lockup, pre-printed on the roll in colour, at the sidebar's proportions: the mark dips just below the baseline
  {
    const f = 42 / 20, size = 24 * f, base = top + 48 + 40;
    c.font = sans(600, 42); c.letterSpacing = '-1.5px';
    const tw = c.measureText('staged').width, name = await logoImage(180, 60, word(4, 44, 42, INK)).catch(() => null), x = W / 2 - (size + 1.6 * f + tw) / 2;
    if (mark) c.drawImage(mark, x, base + 6 * f - size + 2, size, size);
    c.fillStyle = INK; c.textAlign = 'left'; if (name) c.drawImage(name, x + size + 1.6 * f - 4, base - 44, 180, 60); else c.fillText('staged', x + size + 1.6 * f, base); c.letterSpacing = '0px';
  }

  // The print goes on its own layer, so its unevenness can be rubbed out of the ink alone: specks,
  // lighter bands where the paper slipped, and a fade toward the edges where the head presses less.
  const layer = document.createElement('canvas'); layer.width = canvas.width; layer.height = canvas.height;
  const k = layer.getContext('2d');
  k.scale(scale, scale); k.fillStyle = INK;
  let y = top + HEAD;
  for (const r of rows) { r.draw(k, y); y += r.h; }
  k.globalCompositeOperation = 'destination-out';
  k.setTransform(1, 0, 0, 1, 0, 0);
  k.fillStyle = k.createPattern(wear(), 'repeat'); k.fillRect(0, 0, layer.width, layer.height);
  k.setTransform(scale, 0, 0, scale, 0, 0);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let by = top; by < top + paperH; by += 6 + rnd() * 26) { k.fillStyle = `rgba(0,0,0,${rnd() * 0.16})`; k.fillRect(X0, by, PAPER, 3 + rnd() * 14); }
  const fade = k.createLinearGradient(X0, 0, X1, 0);
  fade.addColorStop(0, 'rgba(0,0,0,.34)'); fade.addColorStop(0.16, 'rgba(0,0,0,0)'); fade.addColorStop(0.9, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,.2)');
  k.fillStyle = fade; k.fillRect(X0, top, PAPER, paperH);
  // one thin line a worn head misses
  k.fillStyle = 'rgba(0,0,0,.5)'; k.fillRect(X0 + PAPER * 0.71 - 1, top + HEAD, 2, paperH - HEAD);
  c.globalAlpha = 0.93; c.drawImage(layer, 0, 0, W, H); c.globalAlpha = 1;
  // the green rubber stamp, a little crooked: beside the code, or on the blank strip when there is none
  c.save();
  c.translate(s.qr ? X1 - 150 : W / 2, stampAt); c.rotate(-0.19);
  c.globalAlpha = 0.85; c.globalCompositeOperation = 'multiply'; c.strokeStyle = GREEN; c.fillStyle = GREEN; c.lineWidth = 4;
  c.beginPath(); c.roundRect(-96, -41, 192, 82, 16); c.stroke();
  c.font = mono(600, 31); c.textAlign = 'center'; c.letterSpacing = '6px'; c.fillText(s.stamp[0].toUpperCase(), 3, 4);
  c.font = mono(500, 18); c.letterSpacing = '3px'; c.fillText(s.stamp[1].toUpperCase(), 2, 28);
  c.restore();
  c.restore();

  c.font = mono(500, 19); c.fillStyle = '#78716c'; c.textAlign = 'center'; c.letterSpacing = '2px';
  c.fillText('pushed with staged', W / 2, H - 70); c.letterSpacing = '0px';

  return new Promise((ok) => canvas.toBlob(ok, 'image/png'));
}

// Saves the picture to Downloads and puts it on the clipboard, ready to paste into a post.
export async function shareSpec(s, best) {
  const blob = await specImage(s, best);
  if (!blob) throw new Error("Couldn't draw the picture");
  const a = document.createElement('a');
  a.download = `${s.file.replace(/[^\w.-]+/g, '-')}.png`;
  a.href = URL.createObjectURL(blob);
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  // the clipboard can ask for permission and never answer, so don't wait on it for long
  let copied = false;
  try { await Promise.race([navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).then(() => { copied = true; }), new Promise((ok) => setTimeout(ok, 1500))]); } catch {}
  return { copied };
}
