// Shared shape drawing for participant page and host overlay.
// Coordinates are pixels in the target canvas.
(function (global) {
  'use strict';

  // Pointer trail: the whole trail stays while dragging and for
  // POINTER_HOLD_MS after release, then disappears at once (no
  // per-point fade from the tail, which made the gesture hard to
  // follow on other screens; 2026-12-26). One hold duration for
  // every screen. The point cap bounds a long drag: at ~60
  // pointermove/s, 1200 points is about 20 seconds of trail.
  const POINTER_HOLD_MS = 2000;
  const POINTER_MAX_POINTS = 1200;

  function trimPointerPoints(points) {
    return points.length > POINTER_MAX_POINTS
      ? points.slice(points.length - POINTER_MAX_POINTS) : points;
  }

  // endedAt is null while dragging; after release the trail lives
  // until endedAt + POINTER_HOLD_MS, then vanishes whole.
  function pointerTrailAlive(points, endedAt, now) {
    return points.length > 0 &&
      (endedAt == null || now - endedAt <= POINTER_HOLD_MS);
  }

  // Re-anchor received points to arrival time, preserving the
  // spacing inside the batch: the newest point starts fading now,
  // older points keep their age relative to it -- exactly what the
  // sender sees locally. Using the sender's timestamps as-is (the
  // old host behaviour) let network delay and clock skew eat the
  // fade, so the trail was gone almost as soon as it appeared.
  function normalizePointerPoints(points, now) {
    const list = (points || []).filter((p) => p &&
      typeof p.x === 'number' && typeof p.y === 'number');
    if (!list.length) return [];
    const newest = Math.max(...list.map((p) =>
      typeof p.t === 'number' ? p.t : now));
    return list.map((p) => ({
      x: p.x,
      y: p.y,
      t: now - Math.max(0, newest -
        (typeof p.t === 'number' ? p.t : newest)),
    }));
  }

  // Symbol annotations: one path per kind in a 100x100 box, shared
  // by the canvas (Path2D), the record HTML (SVG) and the picker
  // buttons (inline SVG), so every surface draws the same glyph.
  // Path drawing instead of an icon font: eleven glyphs cost a few
  // hundred bytes, a font subset would be tens of KB in the single
  // participant file. Kinds are chosen so a meeting can say
  // ここ (pin/star), よい (check/heart), だめ (cross), 質問
  // (question), 注意 (triangle/exclaim) by shape alone, without
  // relying on colour -- the same idea as Material Symbols.
  // mode: 'fill' solid, 'stroke' outline strokes only,
  // 'fill-stroke' light fill plus outline.
  const SYMBOLS = [
    { id: 'star', label: '星', mode: 'fill', fillAlpha: 0.85,
      path: 'M50 4 L61.8 37.6 L97.6 38.2 L69.1 59.9 L79.4 94.1 ' +
        'L50 73.8 L20.6 94.1 L30.9 59.9 L2.4 38.2 L38.2 37.6 Z' },
    { id: 'triangle', label: '三角', mode: 'fill-stroke',
      fillAlpha: 0.25, path: 'M50 8 L94 88 L6 88 Z' },
    { id: 'pin', label: 'ピン', mode: 'fill', fillAlpha: 0.9,
      path: 'M50 96 C34 72 16 56 16 34 a34 34 0 1 1 68 0 ' +
        'C84 56 66 72 50 96 Z M50 47 a13 13 0 1 1 0.001 0 Z' },
    { id: 'check', label: 'チェック', mode: 'stroke',
      path: 'M13 55 L39 81 L88 19' },
    { id: 'cross', label: 'バツ', mode: 'stroke',
      path: 'M22 22 L78 78 M78 22 L22 78' },
    { id: 'question', label: '疑問符', mode: 'stroke',
      path: 'M33 35 C33 19 43 10 54 10 C68 10 77 19 77 31 ' +
        'C77 45 63 49 55 57 C50 62 49 67 49 73 ' +
        'M49.5 88.5 h0.01' },
    { id: 'exclaim', label: '感嘆符', mode: 'stroke',
      path: 'M50 9 V63 M50 87 h0.01' },
    { id: 'heart', label: 'ハート', mode: 'fill', fillAlpha: 0.85,
      path: 'M50 89 C20 63 8 45 8 29 C8 15 18 6 30 6 ' +
        'C40 6 47 12 50 20 C53 12 60 6 70 6 C82 6 92 15 92 29 ' +
        'C92 45 80 63 50 89 Z' },
    { id: 'circle', label: '丸印', mode: 'fill-stroke',
      fillAlpha: 0.15,
      path: 'M50 6 a44 44 0 1 0 0.001 0 Z' },
    { id: 'square', label: '四角印', mode: 'fill-stroke',
      fillAlpha: 0.15, path: 'M10 10 H90 V90 H10 Z' },
    { id: 'arrow', label: '矢印', mode: 'stroke',
      path: 'M10 50 H76 M54 22 L84 50 L54 78' },
  ];
  function symbolKind(id) {
    return SYMBOLS.find((s) => s.id === id) || SYMBOLS[0];
  }

  // Stage size for the participant page: at zoom 1 the shared
  // image fits the available box exactly (aspect preserved, one
  // dimension touches the box), so no page scroll is needed and
  // no dead space is left under the image. Zoom multiplies the
  // fit size; scrolling then happens inside the stage container
  // as before. (100% used to mean the host's real CSS size, which
  // left a large black band and a page scrollbar whenever the
  // participant window was taller than the host viewport --
  // real device 2026-12-26.)
  function fitStageSize(base, avail, zoom) {
    const bw = Math.max(1, base.w);
    const bh = Math.max(1, base.h);
    const aw = Math.max(1, avail.w);
    const ah = Math.max(1, avail.h);
    const fit = Math.min(aw / bw, ah / bh);
    const scale = fit * Math.max(0.01, zoom || 1);
    return {
      w: Math.max(1, Math.round(bw * scale)),
      h: Math.max(1, Math.round(bh * scale)),
      fit,
      scale,
    };
  }

  // How long a "copied" panel stays before closing itself. The
  // copy is always the user's explicit button press (never
  // automatic: it would overwrite the clipboard, host decision
  // 2026-12-27), so a beat of feedback is enough. Failure never
  // auto-closes: the panel is the fallback (select + Ctrl+C), so
  // it must stay until the user closes it.
  function copyAutoCloseMs(ok) {
    if (!ok) return null;
    return 1400;
  }

  // While an annotation is dragged (move/resize), its geometry is
  // sent to the host at this interval instead of only on release.
  // The host screenshot has the annotation subtracted at the host's
  // known position; if that position stays at the drag start, the
  // subtraction fill is exposed where the annotation used to be --
  // the owner-name label's afterimage seen at 300% zoom (real
  // device 2026-12-26). 80ms keeps the fill under the annotation
  // without flooding the host with an upsert per pointermove.
  const DRAG_SEND_INTERVAL_MS = 80;
  function dragSendDue(lastSentAt, now) {
    return !lastSentAt || now - lastSentAt >= DRAG_SEND_INTERVAL_MS;
  }

  // Screenshot subtraction (background.js) recovers the page under
  // a translucent annotation pixel by un-blending:
  // bg = (captured - fg*alpha) / (1-alpha). The capture is JPEG
  // quality 60, so its error is amplified by 1/(1-alpha): at the
  // owner-name label's old alpha 0.9 that is 10x, and the orange
  // fringe survived subtraction as a label afterimage that the
  // participant's redraw (fixed-size label, whatever the zoom)
  // could not cover (real device 2026-12-26, still present after
  // the drag-send fix). Pixels at or above this alpha are instead
  // treated as opaque and neighbour-filled, capping the un-blend
  // amplification at 2x. Marker (0.35), rect/ellipse fill (0.12)
  // and fill-stroke symbols (0.15-0.25) stay un-blended so the
  // text under them remains readable; solid symbols (0.85-0.9)
  // and the label are neighbour-filled and redrawn on top.
  const SUBTRACT_OPAQUE_ALPHA = 0.5;
  function subtractPixelKind(alpha) {
    if (!(alpha > 0.008)) return 'none';
    return alpha >= SUBTRACT_OPAQUE_ALPHA ? 'opaque' : 'unblend';
  }
  // JPEG chroma bleeding spreads a saturated label/symbol colour
  // several pixels past the drawn shape, into pixels the snapshot
  // calls annotation-free. The opaque mask is dilated by this
  // many capture pixels before neighbour-filling so the bleed is
  // filled too; the participant redraw covers the shape itself,
  // so the filled ring only has to look like background.
  const SUBTRACT_DILATE_PX = 6;
  // Six pixels is not the whole bleed: JPEG chroma subsampling at
  // quality 60 spreads a saturated pink label's tint 15-25 capture
  // pixels out, weaker with distance. Neighbour-filling from the
  // first "known" pixels past the dilation therefore seeded the
  // fill with that tint and smeared it back over the whole masked
  // area -- the pink trapezoid above the name label and the blobs
  // under a dashed line, plainly visible when the participant
  // zooms to 200% (real device 2026-12-27, Loop share; reproduced
  // locally, the shared image itself carried the smear, so zooming
  // back to 100% and in again could not clear it). The mask
  // therefore also floods outward through pixels tinted like the
  // annotation colour, up to this radius, so the fill seeds are
  // past the bleed. The flood only travels through tinted pixels,
  // so a separate coloured page element near the annotation is
  // not swallowed unless the bleed actually touches it.
  const SUBTRACT_BLEED_RADIUS_PX = 28;
  // Is capture pixel p (RGB array-like) tinted like annotation
  // colour fg? Compare chroma direction (colour minus its mean):
  // bleed is the annotation colour diluted toward the background,
  // so its chroma points the same way, only weaker. Grey/black
  // text and white background have almost no chroma and never
  // match; a saturated page colour pointing another way does not
  // either.
  function isAnnotationBleed(p, fg) {
    const pg = (p[0] + p[1] + p[2]) / 3;
    const fgMean = (fg[0] + fg[1] + fg[2]) / 3;
    const pv = [p[0] - pg, p[1] - pg, p[2] - pg];
    const fv = [fg[0] - fgMean, fg[1] - fgMean, fg[2] - fgMean];
    const pNorm = Math.hypot(pv[0], pv[1], pv[2]);
    const fNorm = Math.hypot(fv[0], fv[1], fv[2]);
    if (pNorm < 12 || fNorm < 40) return false;
    const cos = (pv[0] * fv[0] + pv[1] * fv[1] + pv[2] * fv[2]) /
      (pNorm * fNorm);
    return cos > 0.92;
  }
  // How to draw the annotation snapshot into capture-sized
  // coordinates. Normally the snapshot is already capture-sized
  // (the content script crops it), or wider by a classic scrollbar
  // the capture excludes -- then top-left alignment with clipping
  // is exact. But the capture bitmap's scale is not guaranteed to
  // equal devicePixelRatio (headless/emulated displays return a
  // CSS-sized bitmap at DPR 1.25, measured 2026-12-27): then the
  // snapshot is uniformly larger in both dimensions, and drawing
  // it unscaled puts every mask pixel at 1.25x the baked
  // annotation's position, so subtraction misses and the baked
  // copy stays, offset up-left from the participant's redraw.
  // A uniform scale mismatch (same aspect ratio, different size)
  // is therefore scaled to fit; anything else keeps top-left
  // clipping. Returns {width, height} to draw the snapshot at.
  function snapshotDrawSize(shotW, shotH, annW, annH) {
    if (annW === shotW && annH === shotH) {
      return { width: annW, height: annH };
    }
    const shotRatio = shotW / Math.max(1, shotH);
    const annRatio = annW / Math.max(1, annH);
    // 0.2%: a uniform scale mismatch keeps the aspect ratio
    // exact up to bitmap rounding, while a scrollbar-width
    // difference shifts it by roughly 1%.
    if (Math.abs(annRatio - shotRatio) / shotRatio < 0.002) {
      return { width: shotW, height: shotH };
    }
    return { width: annW, height: annH };
  }

  // CSS size of the captured area, from the capture bitmap size
  // and the host viewport. Normally bitmap = CSS area x
  // devicePixelRatio, and dividing recovers the area (narrower
  // than innerWidth by a classic scrollbar). But the capture
  // bitmap's scale is not guaranteed to equal devicePixelRatio
  // (headless/emulated display at DPR 1.25 returns a CSS-sized
  // bitmap, measured 2026-12-27): dividing then invents a
  // capture area 20% narrower than the viewport, host annotations
  // are drawn at fractions of that invented area, and the baked
  // copy lands up-left of the participant's redraw with the
  // subtraction mask missing it entirely. A recovered width far
  // below innerWidth (more than any scrollbar) therefore means
  // the bitmap scale is not the DPR; the captured area is the
  // viewport itself at bitmap scale, so its CSS size is the
  // bitmap size scaled by innerWidth/bitmapWidth.
  function captureCssSize(bitmapW, bitmapH, viewport) {
    const dpr = (viewport && viewport.devicePixelRatio) || 1;
    const innerW = viewport && viewport.innerWidth;
    const rawW = bitmapW / dpr;
    if (innerW && rawW < innerW - 40) {
      const scale = innerW / Math.max(1, bitmapW);
      return { width: bitmapW * scale, height: bitmapH * scale };
    }
    return { width: rawW, height: bitmapH / dpr };
  }

  // Symbol annotations keep a square on screen:
  // size is one pixel length, converted per axis because relative
  // coordinates stretch with the stage aspect ratio.
  function symbolSize(sizePx, stageW, stageH) {
    const side = Math.max(1, sizePx);
    return { w: side / Math.max(1, stageW), h: side / Math.max(1, stageH) };
  }

  // Line endpoints are fractions of the bounding box (each 0 or 1
  // for a straight segment), so anchoring/scrolling that moves the
  // box moves the whole line with it.
  function lineEndpoints(obj, rect) {
    const fx1 = typeof obj.fx1 === 'number' ? obj.fx1 : 0;
    const fy1 = typeof obj.fy1 === 'number' ? obj.fy1 : 0;
    const fx2 = typeof obj.fx2 === 'number' ? obj.fx2 : 1;
    const fy2 = typeof obj.fy2 === 'number' ? obj.fy2 : 1;
    return {
      x1: rect.x + fx1 * rect.w, y1: rect.y + fy1 * rect.h,
      x2: rect.x + fx2 * rect.w, y2: rect.y + fy2 * rect.h,
    };
  }

  // Drag-placed annotations need a deliberate drag: a bare click
  // (a few px of jitter) must not leave a shape behind. 12px is
  // half the 24px minimum annotation size and well above click
  // jitter, while still shorter than any intentional range.
  // Click-placed annotations (symbol, sticky) are exempt by design.
  const MIN_DRAG_PX = 12;
  const DRAG_PLACED_TYPES = ['rect', 'ellipse', 'marker', 'line'];
  function meetsMinDrag(type, dxPx, dyPx) {
    if (!DRAG_PLACED_TYPES.includes(type)) return true;
    return Math.hypot(dxPx, dyPx) >= MIN_DRAG_PX;
  }

  function lineDash(style, width) {
    if (style === 'dashed') return [width * 4, width * 3];
    if (style === 'dotted') return [0.1, width * 2.4];
    return [];
  }

  function mixWithWhite(hex, ratio) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '#fff8e1';
    const n = parseInt(m[1], 16);
    const r = Math.round(((n >> 16) & 255) * (1 - ratio) + 255 * ratio);
    const g = Math.round(((n >> 8) & 255) * (1 - ratio) + 255 * ratio);
    const b = Math.round((n & 255) * (1 - ratio) + 255 * ratio);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  // Sticky note: pastel background, owner header strip, wrapped text.
  function stickyHeaderH(rect) {
    return Math.min(20, Math.max(14, rect.h * 0.16));
  }

  function drawSticky(ctx, obj, rect, opts) {
    const color = obj.color || '#f9a825';
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = mixWithWhite(color, 0.78);
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

    const headerH = stickyHeaderH(rect);
    ctx.fillStyle = color;
    ctx.fillRect(rect.x, rect.y, rect.w, headerH);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold ' + Math.max(10, headerH - 6) + 'px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(obj.ownerName || '', rect.x + 6, rect.y + headerH / 2 + 0.5,
      Math.max(10, rect.w - 12));

    // While the participant edits this sticky, the textarea
    // overlays the body area; drawing the stored text too would
    // double it (real-device report 2026-12-26).
    if (opts && opts.hideStickyText) { ctx.restore(); return; }
    const fontSize = Math.max(11, Math.min(16, rect.w / 13));
    const lineH = fontSize * 1.45;
    const pad = 8;
    const maxW = Math.max(10, rect.w - pad * 2);
    ctx.fillStyle = '#263238';
    ctx.font = fontSize + 'px sans-serif';
    ctx.textBaseline = 'top';
    const lines = [];
    for (const para of String(obj.text || '').split('\n')) {
      if (para === '') { lines.push(''); continue; }
      let line = '';
      for (const ch of para) {
        if (line && ctx.measureText(line + ch).width > maxW) {
          lines.push(line);
          line = ch;
        } else {
          line += ch;
        }
      }
      lines.push(line);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x + 1, rect.y + headerH + 1, rect.w - 2, rect.h - headerH - 2);
    ctx.clip();
    lines.forEach((line, i) => {
      ctx.fillText(line, rect.x + pad, rect.y + headerH + pad * 0.7 + i * lineH);
    });
    ctx.restore();
    ctx.restore();
  }

  // Where the owner-name label sits for one annotation. Lines and
  // markers hug the text they underline/highlight, so a label
  // above the rect lands on the text itself (real-device report
  // 2026-12-26: a two-line quote underline carried a label over
  // each line's first words). Those go beside the start instead:
  // left of it when there is room, right of the end when not, and
  // only above (clamped inside the canvas) when neither side fits.
  // Other shapes keep the label above the box. canvasW may be
  // omitted; then the right side is assumed to fit.
  function labelRect(obj, rect, textWidth, canvasW) {
    const w = textWidth + 8;
    const h = 16;
    if (obj.type === 'line' || obj.type === 'marker') {
      const cy = rect.y + rect.h / 2;
      const left = rect.x - w - 4;
      if (left >= 0) return { x: left, y: cy - h / 2, w, h };
      const right = rect.x + rect.w + 4;
      if (!canvasW || right + w <= canvasW) {
        return { x: right, y: cy - h / 2, w, h };
      }
      const x = Math.max(0, Math.min(rect.x, canvasW - w));
      return { x, y: rect.y - 18, w, h };
    }
    return { x: rect.x, y: rect.y - 18, w, h };
  }

  // Which annotations carry the owner-name label. A wrapped quote
  // line/marker is several objects (one per visual line) sharing a
  // groupId; labelling every line buried the text under repeated
  // names, so only the topmost remaining member of a group is
  // labelled. Computed from the visible list at draw time, so
  // deleting or resolving the labelled line hands the label to
  // the next line instead of losing it. Ungrouped annotations
  // always carry their own label.
  function labelBearerIds(objects) {
    const bearers = new Set();
    const groups = new Map();
    for (const obj of objects || []) {
      if (!obj || !obj.ownerName || obj.type === 'sticky') continue;
      if (!obj.groupId) {
        bearers.add(obj.id);
        continue;
      }
      const key = obj.groupId + '|' + (obj.ownerId || '') +
        '|' + (obj.pageId || '');
      const current = groups.get(key);
      if (!current || obj.y < current.y ||
          (obj.y === current.y && obj.x < current.x)) {
        groups.set(key, obj);
      }
    }
    for (const obj of groups.values()) bearers.add(obj.id);
    return bearers;
  }

  // obj: {type, color, ownerName, text?}; rect: {x, y, w, h} in canvas pixels.
  function drawObject(ctx, obj, rect, opts) {
    const options = opts || {};
    const color = obj.color || '#e53935';
    ctx.save();
    // Resolved annotations stay visible but fade back and carry a
    // 解決済み tag; carried-over ones (restored from an earlier
    // meeting's archive) get a dashed frame and a 前回以前 tag so
    // nobody mistakes them for today's pointing. Every alpha below
    // is multiplied by baseAlpha: resetting globalAlpha to 1 in a
    // shape branch would silently undo the resolved fade (the bug
    // reported 2026-12-23, where only sticky notes looked faded).
    const baseAlpha = obj.resolved ? 0.35 : 1;
    ctx.globalAlpha = baseAlpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(2, Math.min(rect.w, rect.h) * 0.06);
    ctx.lineJoin = 'round';

    if (obj.type === 'sticky') {
      drawSticky(ctx, obj, rect, options);
    } else if (obj.type === 'rect') {
      ctx.globalAlpha = 0.12 * baseAlpha;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.globalAlpha = baseAlpha;
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    } else if (obj.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(rect.x + rect.w / 2, rect.y + rect.h / 2,
        Math.abs(rect.w / 2), Math.abs(rect.h / 2), 0, 0, Math.PI * 2);
      ctx.globalAlpha = 0.12 * baseAlpha;
      ctx.fill();
      ctx.globalAlpha = baseAlpha;
      ctx.stroke();
    } else if (obj.type === 'marker') {
      ctx.globalAlpha = 0.35 * baseAlpha;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.globalAlpha = baseAlpha;
    } else if (obj.type === 'symbol') {
      const kind = symbolKind(obj.symbol);
      // Square on screen regardless of the stored box: symbols do
      // not stretch independently in width and height.
      const side = Math.min(rect.w, rect.h);
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      ctx.save();
      ctx.translate(cx - side / 2, cy - side / 2);
      ctx.scale(side / 100, side / 100);
      ctx.lineCap = 'round';
      const path = new Path2D(kind.path);
      if (kind.mode !== 'stroke') {
        ctx.globalAlpha = (kind.fillAlpha || 0.85) * baseAlpha;
        // evenodd so the pin's inner circle stays a hole.
        ctx.fill(path, 'evenodd');
      }
      ctx.globalAlpha = baseAlpha;
      ctx.lineWidth = kind.mode === 'stroke' ? 12 : 6;
      ctx.stroke(path);
      ctx.restore();
    } else if (obj.type === 'line') {
      const p = lineEndpoints(obj, rect);
      const width = Math.max(3, Math.min(6,
        Math.hypot(rect.w, rect.h) * 0.02));
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.setLineDash(lineDash(obj.lineStyle, width));
      ctx.beginPath();
      ctx.moveTo(p.x1, p.y1);
      ctx.lineTo(p.x2, p.y2);
      ctx.stroke();
      ctx.setLineDash([]);
      const arrow = (tx, ty, fx, fy) => {
        const angle = Math.atan2(ty - fy, tx - fx);
        const len = Math.max(12, width * 4);
        for (const spread of [2.65, -2.65]) {
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(tx + len * Math.cos(angle + spread),
            ty + len * Math.sin(angle + spread));
          ctx.stroke();
        }
      };
      if (obj.arrow === 'end' || obj.arrow === 'both') {
        arrow(p.x2, p.y2, p.x1, p.y1);
      }
      if (obj.arrow === 'both') arrow(p.x1, p.y1, p.x2, p.y2);
    }

    if (options.selected || options.selectedOther) {
      // Own selection: dark dashed frame with four corner handles.
      // The handles are a constant screen size (the canvas is drawn
      // in CSS pixels), so they stay grabbable at any zoom. Someone
      // else's annotation gets a grey frame and no handles: it can be
      // inspected, never moved, resized, or deleted.
      ctx.save();
      ctx.globalAlpha = 1;
      const own = !!options.selected;
      ctx.strokeStyle = own ? '#111' : '#757575';
      ctx.lineWidth = own ? 1.5 : 1;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(rect.x - 4, rect.y - 4, rect.w + 8, rect.h + 8);
      ctx.setLineDash([]);
      if (own) {
        const size = 14;
        const corners = obj.type === 'line'
          ? (() => {
              const p = lineEndpoints(obj, rect);
              return [[p.x1, p.y1], [p.x2, p.y2]];
            })()
          : [
              [rect.x, rect.y],
              [rect.x + rect.w, rect.y],
              [rect.x, rect.y + rect.h],
              [rect.x + rect.w, rect.y + rect.h],
            ];
        for (const [cx, cy] of corners) {
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = '#111';
          ctx.lineWidth = 1.5;
          ctx.fillRect(cx - size / 2, cy - size / 2, size, size);
          ctx.strokeRect(cx - size / 2, cy - size / 2, size, size);
        }
      }
      ctx.restore();
    }

    if (obj.carriedOver) {
      ctx.save();
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rect.x - 3, rect.y - 3, rect.w + 6, rect.h + 6);
      ctx.setLineDash([]);
      ctx.font = 'bold 11px sans-serif';
      const tag = '前回以前';
      const tw = ctx.measureText(tag).width;
      ctx.fillStyle = color;
      ctx.fillRect(rect.x + rect.w - tw - 8, rect.y - 17, tw + 8, 15);
      ctx.fillStyle = '#fff';
      ctx.fillText(tag, rect.x + rect.w - tw - 4, rect.y - 5);
      ctx.restore();
    }

    if (obj.resolved) {
      // A grey tag under the annotation, kept at full opacity so the
      // state reads at a glance even though the shape itself fades.
      ctx.save();
      ctx.globalAlpha = 0.92;
      ctx.font = 'bold 11px sans-serif';
      const tag = '解決済み';
      const tw = ctx.measureText(tag).width;
      const tx = rect.x;
      const ty = rect.y + rect.h + 3;
      ctx.fillStyle = '#616161';
      ctx.fillRect(tx, ty, tw + 8, 15);
      ctx.fillStyle = '#fff';
      ctx.fillText(tag, tx + 4, ty + 11);
      ctx.restore();
    }

    // Sticky notes carry the owner name in their header strip already.
    if (options.label && obj.ownerName && obj.type !== 'sticky') {
      ctx.font = '12px sans-serif';
      const label = obj.ownerName;
      const tw = ctx.measureText(label).width;
      // No clamping to the canvas top: a clamped label stayed
      // pinned at y=0 after its shape scrolled out, while a sticky
      // note (name in its header) vanished whole -- inconsistent
      // (real-device report 2026-12-23). Let the canvas clip it.
      const box = labelRect(obj, rect, tw, options.canvasW);
      const lx = box.x;
      const ly = box.y;
      // Opaque, not 0.9: a translucent label is un-blended during
      // screenshot subtraction and JPEG error leaves an orange
      // fringe (see SUBTRACT_OPAQUE_ALPHA). Opaque pixels are
      // neighbour-filled and redrawn exactly.
      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly, tw + 8, 16);
      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = '#fff';
      ctx.fillText(label, lx + 4, ly + 12);
    }
    ctx.restore();
  }

  // points: [{x, y, t}] in canvas pixels. Uniform alpha/width for
  // the whole trail; lifetime is pointerTrailAlive's job.
  function drawPointer(ctx, points, color) {
    if (!points || points.length < 1) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 6;
    if (points.length > 1) {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
    }
    const head = points[points.length - 1];
    ctx.globalAlpha = 0.95;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(head.x, head.y, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }


  // --- shared UI logic (host page / popup / participant / content) ---
  // These surfaces show the same meeting from different seats; the
  // judgement and wording live here once so a mark never means one
  // thing on one screen and another thing on the next. DOM building
  // and styling stay with each surface.

  const JOIN_REJECT_TEXT = {
    expired: 'この招待リンク／招待コードの期限が切れています。' +
      'ホストに新しい招待リンクをもらってください。',
    attempts: '参加の試行回数が上限に達しました。' +
      'ホストに招待コードを再発行してもらってください。',
    closed: 'ホストが新しい参加を締め切っているか、' +
      'セッションを終了しています。締め切りならホストに新しい参加の' +
      '再開を、終了なら新しい招待コードを、ホストに確認してください。',
    'meeting-ended': 'セッションが終了したため、この招待コードは' +
      '無効になりました。ホストから新しい招待コードを' +
      'もらってください。',
    'already-joined': 'このブラウザは既にこのセッションに参加しています。' +
      '別の参加者として入る場合は、別のブラウザやプロファイルから' +
      '参加してください。入り直す場合は、先に参加中のタブで' +
      '退出してから、もう一度招待コードを入力してください。',
    'agent-not-allowed': 'ホストが「エージェントの参加」を' +
      'オフにしています。ホストにオンにしてもらってから、' +
      'もう一度参加してください。',
  };

  // detailed: participant-facing notices explain a disconnect;
  // the host roster history stays terse.
  function presenceText(kind, detailed) {
    if (kind === 'disconnected' && detailed) {
      return 'との接続が切れました（ブラウザを閉じたか、' +
        'ネットワーク切断の可能性があります）';
    }
    return {
      joined: 'が参加しました',
      rejoined: 'が再参加しました',
      left: 'が退席しました',
      disconnected: 'との接続が切れました',
      'meeting-ended': 'はセッション終了に伴い切断されました',
    }[kind] || '';
  }

  function rosterStatusLabel(status, parenthesized) {
    const label = status === 'connected' ? '接続中'
      : status === 'left' ? '退席'
        : status === 'meeting-ended' ? 'セッション終了で切断'
          : status === 'disconnected' ? '切断' : '';
    if (!label) return '';
    return parenthesized
      ? (status === 'connected' ? '' : '（' + label + '）')
      : label;
  }

  // One row per shared tab: the page the tab currently shows, or
  // the latest explicitly shared page while the host is elsewhere
  // in that tab.
  function sharedTabRows(pages) {
    const byTab = new Map();
    for (const page of pages || []) {
      const prev = byTab.get(page.tabId);
      if (!prev || page.isTabCurrent ||
          (!prev.isTabCurrent && page.tabShared)) {
        byTab.set(page.tabId, page);
      }
    }
    return Array.from(byTab.values());
  }

  function classifySharedTabs(pages) {
    const rows = sharedTabRows(pages);
    return {
      rows,
      active: rows.filter((page) => page.tabShared && !page.tabClosed),
      inactive: rows.filter((page) => !page.tabShared || page.tabClosed),
    };
  }

  // Marks shown on a shared-tab row, identical on host and popup.
  function sharedTabMarks(page, active) {
    const marks = [];
    if (active && page.isCurrent) marks.push('表示中');
    if (page.objectCount) marks.push('注釈 ' + page.objectCount);
    if (active && !page.annotationsEnabled) marks.push('注釈受付停止');
    if (page.tabClosed) marks.push('閉じたタブ');
    else if (!active) marks.push('共有停止済み');
    if (!active && page.hiddenFromParticipants) {
      marks.push('参加者側では非表示');
    }
    else if (page.navigatedAway) marks.push('ホストは別ページ（未共有）');
    if (active && page.split) marks.push('分割表示');
    if ((page.tabPageCount || 1) > 1) {
      marks.push('同じタブ内ページ' + page.tabPageCount + '件');
    }
    return marks;
  }

  function stopTabButtonLabel() {
    // Per-row button inside the sharing frame / popup tab list:
    // the row and frame already say what stops, so the short
    // 停止 (layout v12). Scope is in the title. One press stops
    // (reversible); no confirm step. The shared page's bar keeps
    // 共有を停止, where no frame names the scope.
    return '停止';
  }

  function stopTabButtonTitle(activeCount) {
    return activeCount > 1
      ? 'このタブの共有を停止します。他のタブの共有は続きます' +
        '（セッションと参加者の接続は続きます）'
      : 'このタブの共有を停止します。共有中のタブが無くなりますが、' +
        'セッションと参加者の接続は続きます';
  }

  // Two-step confirm, used only for ending the session (which
  // disconnects participants): first press arms (label changes),
  // second press within 5s confirms.
  function createStopArmer(onExpire) {
    let armedKey = null;
    let timer = null;
    function clear() {
      armedKey = null;
      if (timer != null) clearTimeout(timer);
      timer = null;
    }
    return {
      isArmed(key) { return armedKey === key; },
      clear,
      // Returns true when this press confirmed.
      press(key) {
        if (armedKey === key) { clear(); return true; }
        clear();
        armedKey = key;
        timer = setTimeout(() => {
          clear();
          if (onExpire) onExpire();
        }, 5000);
        return false;
      },
    };
  }

  // Copy with a verified result: true only when a copy happened.
  // selectFallback (optional) selects the source text first so the
  // execCommand path and a manual Ctrl+C both have something.
  async function copyText(text, selectFallback) {
    if (!text) return false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard &&
          navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      throw new Error('clipboard unavailable');
    } catch (e) { /* fall through */ }
    if (selectFallback) {
      try { selectFallback(); } catch (e) { /* ignore */ }
      try { return document.execCommand('copy'); } catch (e) { return false; }
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      (document.body || document.documentElement).appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  // Brief success / longer failure feedback on the copy button.
  function flashCopyResult(button, ok, originalLabel, setButton) {
    const icon = button.dataset.icon || 'copy';
    setButton(button, ok ? 'check' : icon,
      ok ? 'コピーしました' : 'コピーできませんでした');
    const ms = copyAutoCloseMs(ok) || 5000;
    clearTimeout(button._copyFlashTimer);
    button._copyFlashTimer = setTimeout(() => {
      setButton(button, icon, originalLabel);
    }, ms);
  }

  // Who is looking at this page vs another shared page.
  function viewerGroups(entries, pageId, ownId) {
    const here = [];
    const elsewhere = [];
    for (const entry of entries || []) {
      if (ownId && entry.ownerId === ownId) continue;
      if (pageId && entry.pageId === pageId) here.push(entry);
      else elsewhere.push(entry);
    }
    return { here, elsewhere };
  }

  function syncNameEntryInputs(inputs, mode) {
    for (const input of inputs || []) {
      input.checked = input.value === mode;
      input.disabled = !mode;
    }
  }

  function syncInviteCodeDurationInputs(inputs, minutes) {
    for (const input of inputs || []) {
      input.checked = Number(input.value) === Number(minutes);
      input.disabled = minutes == null;
    }
  }

  // Host setting 「共有を停止したタブの扱い」 (host decision
  // 2026-12-27): 'keep' leaves a stopped tab on the participant
  // screen with its last image and annotations (the default,
  // previous behaviour); 'hide' removes it from the participant
  // list and screen when sharing stops. Annotations stay on the
  // host either way and return when the tab is shared again.
  function normalizeStoppedTabVisibility(value) {
    return value === 'hide' ? 'hide' : 'keep';
  }

  function syncStoppedTabVisibilityInputs(inputs, value) {
    for (const input of inputs || []) {
      input.checked = input.value === value;
      input.disabled = !value;
    }
  }

  // The per-tab visibility toggle, offered in both settings:
  // 「非表示」 stops this tab (if still shared) and removes it
  // from the participant side at once, for a tab shared by
  // mistake; 「表示」 brings a hidden stopped tab back to the
  // participant list without resuming the share. Annotations
  // are kept either way. The label is padded to three full-width
  // characters in both states so the button never changes width
  // (host decision 2026-12-27).
  function hideTabButtonLabel(hidden) {
    return hidden ? '表示\u3000' : '非表示';
  }

  function hideTabButtonTitle(active, hidden) {
    if (hidden) {
      return 'このタブを参加者側の一覧と画面に再び表示します。' +
        '共有は再開せず、最後の画面と注釈が見える状態に戻ります';
    }
    return active
      ? 'このタブの共有を停止し、参加者側の一覧と画面からも' +
        '消します。注釈はホスト側に保持され、「表示」で戻せます'
      : 'このタブを参加者側の一覧と画面から消します。' +
        '注釈はホスト側に保持され、「表示」で戻せます';
  }

  function syncAgentParticipationCheckbox(checkbox, enabled) {
    if (!checkbox) return;
    checkbox.checked = enabled !== false;
    checkbox.disabled = enabled == null;
  }

  // 「セッション情報」の画面取り込み行。ホストと参加者で同じ
  // 項目名を使う（参加者がそのままホストへ伝えられるように）。
  // extra: 参加者側だけの受信回数など、途中に挟む文字列。
  function captureDiagnosticText(stats, options) {
    const st = stats || {};
    const opts = options || {};
    const hostPrefix = opts.hostPrefix ? 'ホストの' : '';
    const notPresenting = {
      'window-unfocused': hostPrefix +
        'ウィンドウにフォーカスが無いため停止中',
      'window-minimized': hostPrefix +
        'ウィンドウが最小化されているため停止中',
      'tab-not-active': (opts.hostPrefix ? 'ホストが' : '') +
        '別のタブを表示しているため停止中',
      'unshared-page': (opts.hostPrefix ? 'ホストが' : '') +
        '共有していないページを表示しているため停止中',
      'no-shared-tab': '共有タブが無いため停止中',
    }[st.notPresentingReason];
    const reason = {
      'not-presenting': notPresenting ||
        (opts.hostPrefix ? 'ホストが' : '') +
          '共有タブを表示していないため停止中',
      split: '分割表示のため停止中',
      mismatch: 'スクロール直後のずれで一時停止中',
      'snapshot-timeout': '注釈の取得待ちで一時停止中',
      error: '取り込みエラーで一時停止中',
    }[st.pausedReason] || '取り込み中';
    const time = (at) => at
      ? new Date(at).toLocaleTimeString('ja-JP') : 'まだ';
    let text = '画面の取り込み: ' + reason +
      '／送った回数 ' + (st.sent || 0) + '回' +
      (opts.extra || '') +
      '／送らなかった回数 ' + ((st.droppedMismatch || 0) +
        (st.droppedSnapshotTimeout || 0)) + '回' +
      '／直して送った回数 ' + (st.repairedMismatch || 0) + '回' +
      '／続けて送らなかった回数 ' + (st.consecutiveDrops || 0) + '回' +
      '／直近のずれ ' +
        Math.round((st.lastMismatchRatio || 0) * 100) + '%' +
      '／最後に送った時刻 ' + time(st.lastSentAt);
    if (opts.hostDetail) {
      text += '／直近の取り込み時間 ' + (st.lastCaptureMs != null
          ? st.lastCaptureMs + 'ms' : 'まだ') +
        '／固まりから復旧した回数 ' + (st.watchdogResets || 0) + '回' +
        '／注釈の差し引きが時間切れになった回数 ' +
          (st.subtractTimeouts || 0) + '回';
    }
    return text;
  }

  // Host bar wording for the two sharing levels. A tab can be
  // sharing (the meeting continues, participants see the last
  // shared page) while the page now shown in that tab was never
  // explicitly shared. Showing only 「このページは未共有」 next
  // to 「共有を停止」 read as a contradiction (real
  // device 2026-12-26), so the suspended label names both
  // levels, the add button says "also share this page", and
  // the stop button names the tab's sharing, not this page.
  function indicatorLabels(state) {
    const s = state || {};
    const many = (s.sharedTabCount || 1) > 1;
    if (s.suspended) {
      return {
        label: 'セッションは共有中・このページは未共有',
        labelTitle: '共有中のセッションは続いていますが、このページは' +
          'まだ参加者に見えていません。「このページも共有する」' +
          'でこのページも共有できます。認証途中のような一時的な' +
          'ページは追加せず、遷移が終わってから押してください',
        addVisible: true,
        addLabel: 'このページも共有する',
        inviteVisible: false,
        overlayVisible: false,
        overlayLabel: '注釈を非表示',
        overlayTitle: '',
        stopLabel: '共有を停止',
        stopTitle: 'このページではなく、このタブで共有中の' +
          'ページの共有を止めます。' + (many
            ? '他のタブの共有は続きます。' : '')
      };
    }
    // State wording says what is happening now, separately for
    // showing existing annotations and accepting new ones: the
    // two toggles are independent, so 「注釈表示・注釈受付停止」
    // read as one switch (real device 2026-12-27). The button
    // beside it names the action, not the state.
    const parts = [
      s.overlayVisible ? '注釈は表示中' : '注釈は非表示',
      s.annotationsEnabled
        ? '新しい注釈を受け付け中' : '新しい注釈は停止中',
    ];
    return {
      label: '● 共有中（' + parts.join('・') + '）',
      labelTitle: 'クリックで、このタブの新しい注釈の受け付けを' +
        '切り替えます（注釈の表示は右のボタンで切り替えます）',
      addVisible: false,
      addLabel: 'このページも共有する',
      inviteVisible: true,
      overlayVisible: true,
      overlayLabel: s.overlayVisible ? '注釈を非表示' : '注釈を表示',
      overlayTitle: s.overlayVisible
        ? 'この画面の注釈を隠します（Alt+Shift+H、ポップアップの' +
          '「注釈表示」と同じ切り替えです。新しい注釈の受け付けは' +
          '変わりません）'
        : '隠している注釈を表示します（Alt+Shift+H、ポップアップの' +
          '「注釈表示」と同じ切り替えです）',
      stopLabel: '共有を停止',
      stopTitle: (many
        ? 'このタブの共有だけを止めます（他のタブの共有は' +
          '続きます）。'
        : '共有を停止します。セッションと参加者の接続は続きます。'),
    };
  }

  global.MPShapes = {
    drawObject,
    stickyHeaderH, drawPointer, POINTER_HOLD_MS, POINTER_MAX_POINTS,
    trimPointerPoints, pointerTrailAlive, normalizePointerPoints,
    symbolSize, lineEndpoints, lineDash, MIN_DRAG_PX, meetsMinDrag,
    labelRect, labelBearerIds,
    SYMBOLS, symbolKind, copyAutoCloseMs, fitStageSize,
    DRAG_SEND_INTERVAL_MS, dragSendDue,
    SUBTRACT_OPAQUE_ALPHA, subtractPixelKind, SUBTRACT_DILATE_PX,
    SUBTRACT_BLEED_RADIUS_PX, isAnnotationBleed, snapshotDrawSize,
    captureCssSize,
    indicatorLabels,
    JOIN_REJECT_TEXT, presenceText, rosterStatusLabel,
    sharedTabRows, classifySharedTabs, sharedTabMarks,
    stopTabButtonLabel, stopTabButtonTitle, createStopArmer,
    copyText, flashCopyResult, viewerGroups,
    syncNameEntryInputs, syncAgentParticipationCheckbox,
    syncInviteCodeDurationInputs,
    normalizeStoppedTabVisibility,
    syncStoppedTabVisibilityInputs,
    hideTabButtonLabel, hideTabButtonTitle,
    captureDiagnosticText,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.MPShapes;
  }
})(typeof window !== 'undefined' ? window : globalThis);
