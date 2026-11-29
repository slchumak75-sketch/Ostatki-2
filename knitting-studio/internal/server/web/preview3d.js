(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Preview3D = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  /**
   * Ray-casting point-in-polygon test.
   */
  function pointInPolygon(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function distToSegmentSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-9) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
    const cx = ax + t * dx, cy = ay + t * dy;
    return (px - cx) * (px - cx) + (py - cy) * (py - cy);
  }

  /**
   * Вырезает область по контурной линии (полигону в нормализованных координатах 0..1).
   * Возвращает:
   * - rgba: буфер с прозрачностью (alpha=0) вне контура (для 3D-модели и наложения)
   * - solidRgba: буфер с чистым фоном bgRgb вне контура (для генерации схемы без мусора)
   * - width, height, bounds, avgBgRgb
   */
  function extractContourCutout(srcRgba, srcW, srcH, normPoly, bgRgb = [250, 247, 242]) {
    if (!normPoly || normPoly.length < 3) {
      const copy = new Uint8ClampedArray(srcRgba);
      return { rgba: copy, solidRgba: new Uint8ClampedArray(srcRgba), width: srcW, height: srcH, avgYarnRgb: bgRgb };
    }

    const polyPx = normPoly.map(p => ({
      x: clamp(p.x, 0, 1) * srcW,
      y: clamp(p.y, 0, 1) * srcH
    }));

    let minX = srcW, minY = srcH, maxX = 0, maxY = 0;
    for (const p of polyPx) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }

    const pad = 4;
    const bx = Math.max(0, Math.floor(minX) - pad);
    const by = Math.max(0, Math.floor(minY) - pad);
    const bw = Math.max(8, Math.min(srcW - bx, Math.ceil(maxX - bx) + pad));
    const bh = Math.max(8, Math.min(srcH - by, Math.ceil(maxY - by) + pad));

    const rgba = new Uint8ClampedArray(bw * bh * 4);
    const solidRgba = new Uint8ClampedArray(bw * bh * 4);
    let sumR = 0, sumG = 0, sumB = 0, insideCount = 0;

    for (let y = 0; y < bh; y++) {
      const sy = by + y;
      for (let x = 0; x < bw; x++) {
        const sx = bx + x;
        const si = (sy * srcW + sx) * 4;
        const di = (y * bw + x) * 4;

        const r = srcRgba[si], g = srcRgba[si + 1], b = srcRgba[si + 2];
        const inside = pointInPolygon(sx + 0.5, sy + 0.5, polyPx);

        // Soft 2px edge feathering
        let minEdgeSq = 999;
        for (let i = 0, j = polyPx.length - 1; i < polyPx.length; j = i++) {
          const dSq = distToSegmentSq(sx + 0.5, sy + 0.5, polyPx[j].x, polyPx[j].y, polyPx[i].x, polyPx[i].y);
          if (dSq < minEdgeSq) minEdgeSq = dSq;
        }

        let alpha = 0;
        if (inside) {
          alpha = minEdgeSq < 2.25 ? Math.round(255 * clamp(0.55 + Math.sqrt(minEdgeSq) * 0.3, 0.5, 1)) : 255;
          sumR += r; sumG += g; sumB += b; insideCount++;
        } else if (minEdgeSq < 1.5) {
          alpha = Math.round(255 * clamp(0.45 - Math.sqrt(minEdgeSq) * 0.3, 0, 0.45));
        }

        rgba[di] = r;
        rgba[di + 1] = g;
        rgba[di + 2] = b;
        rgba[di + 3] = alpha;

        const aNorm = alpha / 255;
        solidRgba[di] = Math.round(r * aNorm + bgRgb[0] * (1 - aNorm));
        solidRgba[di + 1] = Math.round(g * aNorm + bgRgb[1] * (1 - aNorm));
        solidRgba[di + 2] = Math.round(b * aNorm + bgRgb[2] * (1 - aNorm));
        solidRgba[di + 3] = 255;
      }
    }

    const avgYarnRgb = insideCount > 0
      ? [Math.round(sumR / insideCount), Math.round(sumG / insideCount), Math.round(sumB / insideCount)]
      : bgRgb;

    return { rgba, solidRgba, width: bw, height: bh, bounds: { x: bx, y: by, width: bw, height: bh }, avgYarnRgb };
  }

  /**
   * Сэмплирует текстуру (rgba, tw, th) в координатах (u, v) с учётом режима обёртывания.
   * Прозрачные поля вокруг контура аккуратно заменяются на baseRgb (цвет основной пряжи).
   */
  function samplePattern(rgba, tw, th, u, v, wrapMode, baseRgb, isFrontSide) {
    let uu = u, vv = clamp(v, 0, 0.999);
    if (wrapMode === 'single' && !isFrontSide) {
      return baseRgb;
    }
    if (wrapMode === 'mirror') {
      uu = u % 1;
      if (uu < 0) uu += 1;
      if (Math.floor(Math.abs(u)) % 2 === 1) uu = 1 - uu;
    } else {
      // 'repeat' or front of 'single'
      uu = ((u % 1) + 1) % 1;
    }

    const px = clamp(Math.floor(uu * tw), 0, tw - 1);
    const py = clamp(Math.floor(vv * th), 0, th - 1);
    const idx = (py * tw + px) * 4;
    const a = rgba[idx + 3] / 255;
    if (a <= 0.05) return baseRgb;
    if (a >= 0.98) return [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
    return [
      Math.round(rgba[idx] * a + baseRgb[0] * (1 - a)),
      Math.round(rgba[idx + 1] * a + baseRgb[1] * (1 - a)),
      Math.round(rgba[idx + 2] * a + baseRgb[2] * (1 - a))
    ];
  }

  function rotatePoint(x, y, z, yawRad, pitchRad) {
    // Yaw around Y
    const cy = Math.cos(yawRad), sy = Math.sin(yawRad);
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    // Pitch around X
    const cp = Math.cos(pitchRad), sp = Math.sin(pitchRad);
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    return [x1, y2, z2];
  }

  /**
   * Генерирует 3D-треугольники (mesh) для выбранной вязаной формы:
   * 'bag' | 'sweater' | 'cushion' | 'scarf'
   */
  function buildGarmentMesh(shape) {
    const quads = [];

    function addGridSurface(uSteps, vSteps, evalFn, uScale = 1, vScale = 1, part = 'body') {
      const verts = [];
      for (let iv = 0; iv <= vSteps; iv++) {
        const v = iv / vSteps;
        for (let iu = 0; iu <= uSteps; iu++) {
          const u = iu / uSteps;
          const p = evalFn(u, v);
          verts.push({ x: p[0], y: p[1], z: p[2], u: u * uScale, v: v * vScale, rawU: u });
        }
      }
      const stride = uSteps + 1;
      for (let iv = 0; iv < vSteps; iv++) {
        for (let iu = 0; iu < uSteps; iu++) {
          const a = verts[iv * stride + iu];
          const b = verts[iv * stride + iu + 1];
          const c = verts[(iv + 1) * stride + iu + 1];
          const d = verts[(iv + 1) * stride + iu];
          quads.push({ a, b, c, d, part });
        }
      }
    }

    if (shape === 'bag') {
      // Hobo bag body: oval cylinder with U-shaped drape & side gusset
      addGridSurface(40, 26, (u, v) => {
        const ang = u * Math.PI * 2;
        const hNorm = v * 2 - 1; // -1 top, +1 bottom
        // Bottom rounds in, top dips slightly in center (hobo scoop)
        const bottomCurve = 1 - 0.35 * Math.pow(Math.max(0, hNorm), 2.4);
        const scoop = Math.pow(Math.cos(ang), 2) * 0.16 * (1 - v);
        const rx = 0.88 * bottomCurve;
        const rz = 0.40 * bottomCurve * (1 - 0.25 * Math.pow(1 - v, 2));
        const x = Math.sin(ang) * rx;
        const z = Math.cos(ang) * rz;
        const y = -0.58 + v * 1.15 + scoop;
        return [x, y, z];
      }, 2.0, 1.0, 'body');

      // Shoulder strap arch over top
      addGridSurface(28, 8, (u, v) => {
        const t = (u - 0.5) * Math.PI; // -pi/2 .. pi/2
        const archX = Math.sin(t) * 0.80;
        const archY = -0.45 - Math.cos(t) * 0.72;
        const strapW = (v - 0.5) * 0.22;
        return [archX, archY, strapW];
      }, 1.0, 0.3, 'trim');
    } else if (shape === 'sweater') {
      // Torso
      addGridSurface(40, 28, (u, v) => {
        const ang = u * Math.PI * 2;
        const taper = 1 - 0.10 * Math.sin(v * Math.PI);
        const x = Math.sin(ang) * 0.68 * taper;
        const z = Math.cos(ang) * 0.36 * taper;
        const y = -0.78 + v * 1.56;
        return [x, y, z];
      }, 2.0, 1.0, 'body');

      // Left sleeve
      addGridSurface(18, 16, (u, v) => {
        const ang = u * Math.PI * 2;
        const r = 0.21 - v * 0.05;
        const cx = -0.64 - v * 0.56;
        const cy = -0.54 + v * 0.62;
        return [cx + Math.sin(ang) * r * 0.4, cy + Math.cos(ang) * r, Math.sin(ang) * r];
      }, 1.0, 1.0, 'sleeve');

      // Right sleeve
      addGridSurface(18, 16, (u, v) => {
        const ang = u * Math.PI * 2;
        const r = 0.21 - v * 0.05;
        const cx = 0.64 + v * 0.56;
        const cy = -0.54 + v * 0.62;
        return [cx - Math.sin(ang) * r * 0.4, cy + Math.cos(ang) * r, Math.sin(ang) * r];
      }, 1.0, 1.0, 'sleeve');

      // Collar rib
      addGridSurface(24, 6, (u, v) => {
        const ang = u * Math.PI * 2;
        return [Math.sin(ang) * 0.28, -0.84 + v * 0.12, Math.cos(ang) * 0.22];
      }, 1.0, 0.2, 'trim');
    } else if (shape === 'scarf') {
      // Draped 3D knitted scarf / panel wrap with waves
      addGridSurface(42, 24, (u, v) => {
        const ang = u * Math.PI * 2;
        const wave = Math.sin(u * Math.PI * 6) * 0.05;
        const x = Math.sin(ang) * (0.76 + wave);
        const z = Math.cos(ang) * (0.48 + wave);
        const y = -0.62 + v * 1.24 + Math.sin(u * Math.PI * 4) * 0.04;
        return [x, y, z];
      }, 2.0, 1.0, 'body');
    } else {
      // 'cushion' — Plump knitted pillow / square panel
      addGridSurface(38, 28, (u, v) => {
        const ang = u * Math.PI * 2;
        const vn = v * 2 - 1; // -1..1
        const bulge = Math.sqrt(Math.max(0.08, 1 - vn * vn * 0.85));
        const sx = Math.sin(ang);
        const cz = Math.cos(ang);
        const x = Math.sign(sx) * Math.pow(Math.abs(sx), 0.72) * 0.86 * bulge;
        const z = cz * 0.36 * bulge;
        const y = vn * 0.80;
        return [x, y, z];
      }, 2.0, 1.0, 'body');
    }

    return quads;
  }

  /**
   * Отрисовывает 3D-модель с натянутым рисунком (выделенным контуром) на переданный Canvas 2D контекст.
   */
  function render3DPreview(ctx, width, height, texture, opts = {}) {
    const shape = opts.shape || 'bag';
    const yawDeg = opts.yawDeg ?? 0;
    const pitchDeg = opts.pitchDeg ?? 10;
    const wrapMode = opts.wrapMode || 'repeat';
    const relief = opts.relief ?? 0.55;
    const showLabel = opts.label || '';

    // Studio background gradient
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, '#f8f5ef');
    grad.addColorStop(1, '#ece5d9');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    if (!texture || !texture.rgba) return;

    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;
    const baseRgb = opts.baseRgb || texture.avgYarnRgb || [235, 228, 214];
    const quads = buildGarmentMesh(shape);

    // Transform & sort quads back-to-front
    const faces = [];
    for (const q of quads) {
      const pa = rotatePoint(q.a.x, q.a.y, q.a.z, yaw, pitch);
      const pb = rotatePoint(q.b.x, q.b.y, q.b.z, yaw, pitch);
      const pc = rotatePoint(q.c.x, q.c.y, q.c.z, yaw, pitch);
      const pd = rotatePoint(q.d.x, q.d.y, q.d.z, yaw, pitch);

      // Compute face normal
      const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
      const vx = pd[0] - pa[0], vy = pd[1] - pa[1], vz = pd[2] - pa[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;

      // Flip normal if pointing inward on closed surfaces (only render front-facing or double-sided for straps)
      if (q.part !== 'trim' && nz < -0.15) continue;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }

      const avgZ = (pa[2] + pb[2] + pc[2] + pd[2]) * 0.25;
      const avgU = (q.a.u + q.b.u + q.c.u + q.d.u) * 0.25;
      const avgV = (q.a.v + q.b.v + q.c.v + q.d.v) * 0.25;
      const rawU = (q.a.rawU + q.b.rawU + q.c.rawU + q.d.rawU) * 0.25;

      faces.push({ pa, pb, pc, pd, nx, ny, nz, avgZ, avgU, avgV, rawU, part: q.part });
    }

    faces.sort((a, b) => a.avgZ - b.avgZ);

    // Ground soft shadow
    const cx = width * 0.5;
    const cy = height * (shape === 'bag' ? 0.56 : 0.51);
    const scale = Math.min(width, height) * 0.36;

    ctx.save();
    ctx.fillStyle = 'rgba(60, 45, 30, 0.12)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + scale * 1.05, scale * 0.72, scale * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Key light direction (top-left-front) + rim light
    const lx = -0.45, ly = -0.55, lz = 0.70;
    const lLen = Math.hypot(lx, ly, lz);
    const kx = lx / lLen, ky = ly / lLen, kz = lz / lLen;

    for (const f of faces) {
      const isFrontSide = (f.rawU < 0.28 || f.rawU > 0.72);
      const texRgb = f.part === 'trim'
        ? baseRgb
        : samplePattern(texture.rgba, texture.width, texture.height, f.avgU, f.avgV, wrapMode, baseRgb, isFrontSide);

      // Lighting + knitted stitch micro-bump
      const diff = Math.max(0, f.nx * kx + f.ny * ky + f.nz * kz);
      const rim = Math.pow(1 - Math.abs(f.nz), 2.2) * 0.16;
      const knitBump = relief > 0
        ? (Math.sin(f.avgU * 95) * Math.cos(f.avgV * 95) * 0.10 * relief)
        : 0;
      const shade = clamp(0.46 + diff * 0.56 + rim + knitBump, 0.25, 1.15);

      const r = clamp(Math.round(texRgb[0] * shade), 0, 255);
      const g = clamp(Math.round(texRgb[1] * shade), 0, 255);
      const b = clamp(Math.round(texRgb[2] * shade), 0, 255);

      const proj = p => {
        const persp = 3.2 / (3.2 - p[2] * 0.65);
        return [cx + p[0] * scale * persp, cy + p[1] * scale * persp];
      };
      const [ax, ay] = proj(f.pa);
      const [bx, by] = proj(f.pb);
      const [cxp, cyp] = proj(f.pc);
      const [dx, dy] = proj(f.pd);

      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.lineTo(cxp, cyp);
      ctx.lineTo(dx, dy);
      ctx.closePath();
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fill();

      // Subtle stitch-grid line for knitted realism
      if (relief > 0.25) {
        ctx.strokeStyle = `rgba(0,0,0,${(0.05 * relief).toFixed(3)})`;
        ctx.lineWidth = 0.6;
        ctx.stroke();
      } else {
        ctx.strokeStyle = `rgb(${r},${g},${b})`;
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
    }

    if (showLabel) {
      ctx.fillStyle = 'rgba(31, 36, 43, 0.80)';
      ctx.font = 'bold 12px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(showLabel, width / 2, height - 10);
    }
  }

  return {
    pointInPolygon,
    extractContourCutout,
    buildGarmentMesh,
    render3DPreview
  };
});
