// Shared shape drawing for participant page and host overlay.
// Coordinates are pixels in the target canvas.
(function (global) {
  'use strict';

  function starPath(ctx, cx, cy, outerR, innerR) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const x = cx + r * Math.cos(a);
      const y = cy + r * Math.sin(a);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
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
  function drawSticky(ctx, obj, rect) {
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

    const headerH = Math.min(20, Math.max(14, rect.h * 0.16));
    ctx.fillStyle = color;
    ctx.fillRect(rect.x, rect.y, rect.w, headerH);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold ' + Math.max(10, headerH - 6) + 'px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(obj.ownerName || '', rect.x + 6, rect.y + headerH / 2 + 0.5,
      Math.max(10, rect.w - 12));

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
      drawSticky(ctx, obj, rect);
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
    } else if (obj.type === 'star') {
      const r = Math.max(rect.w, rect.h) / 2;
      starPath(ctx, rect.x + rect.w / 2, rect.y + rect.h / 2, r, r * 0.45);
      ctx.globalAlpha = 0.85 * baseAlpha;
      ctx.fill();
      ctx.globalAlpha = baseAlpha;
      ctx.stroke();
    } else if (obj.type === 'triangle') {
      ctx.beginPath();
      ctx.moveTo(rect.x + rect.w / 2, rect.y);
      ctx.lineTo(rect.x + rect.w, rect.y + rect.h);
      ctx.lineTo(rect.x, rect.y + rect.h);
      ctx.closePath();
      ctx.globalAlpha = 0.25 * baseAlpha;
      ctx.fill();
      ctx.globalAlpha = baseAlpha;
      ctx.stroke();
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
        const corners = [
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
      const lx = rect.x;
      // No clamping to the canvas top: a clamped label stayed
      // pinned at y=0 after its shape scrolled out, while a sticky
      // note (name in its header) vanished whole -- inconsistent
      // (real-device report 2026-12-23). Let the canvas clip it.
      const ly = rect.y - 18;
      ctx.globalAlpha = 0.9 * baseAlpha;
      ctx.fillStyle = color;
      ctx.fillRect(lx, ly, tw + 8, 16);
      ctx.globalAlpha = baseAlpha;
      ctx.fillStyle = '#fff';
      ctx.fillText(label, lx + 4, ly + 12);
    }
    ctx.restore();
  }

  // points: [{x, y, t}] in canvas pixels with timestamps; now: ms.
  // Trail fades out over fadeMs.
  function drawLaser(ctx, points, color, now, fadeMs) {
    if (!points || points.length < 2) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 1; i < points.length; i++) {
      const age = now - points[i].t;
      if (age > fadeMs) continue;
      const alpha = 1 - age / fadeMs;
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha * 0.9;
      ctx.lineWidth = 3 + alpha * 3;
      ctx.beginPath();
      ctx.moveTo(points[i - 1].x, points[i - 1].y);
      ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
    const head = points[points.length - 1];
    if (now - head.t <= fadeMs) {
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  global.MPShapes = { drawObject, drawLaser };
})(typeof window !== 'undefined' ? window : globalThis);
