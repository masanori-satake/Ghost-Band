// Ghost-Band セッションの保存ファイル (archive): helpers shared by the
// background worker (build / import), the host page, the
// participant page and the Node test suite. The user-facing name
// is 「セッションの保存ファイル」; `archive` is the internal name.
//
// Archive format v1 (single JSON, screenshots as base64 data URLs):
// { format:'ghost-band-archive', version:1, startedAt, endedAt,
//   pages:[{pageId,url,canonicalUrl,title,screenshot,
//           hiddenFromParticipants}],
//   annotations:[{id,pageId,ownerId,ownerName,color,type,x,y,w,h,
//                 text,createdAt,resolved,resolvedBy,resolvedAt,
//                 carriedOver}],
//   participants:[{ownerId,name,color,kind,method,events:[...]}] }
(function (global) {
  'use strict';

  const FORMAT = 'ghost-band-archive';
  const VERSION = 1;

  const TYPE_LABELS = {
    rect: '四角', ellipse: '丸', marker: 'マーカー',
    sticky: '付箋', symbol: '記号', line: '線',
  };
  const ANNOTATION_TYPES = Object.keys(TYPE_LABELS);

  // Symbol glyphs/labels live in shapes.js (loaded before this
  // file in both pages; required directly under Node tests).
  const Shapes = global.MPShapes ||
    (typeof require !== 'undefined' ? require('./shapes.js') : null);

  function symbolOf(obj) {
    return Shapes ? Shapes.symbolKind(obj.symbol)
      : { id: 'star', label: '星', mode: 'fill', fillAlpha: 0.85,
          path: '' };
  }

  function typeLabel(obj) {
    if (obj.type === 'symbol') {
      return symbolOf(obj).label;
    }
    if (obj.type === 'line') {
      const style = { dashed: '破線', dotted: '点線' }[obj.lineStyle] ||
        '実線';
      const arrow = { end: '・片方矢印', both: '・両方矢印' }[obj.arrow] ||
        '';
      return '線（' + style + arrow + '）';
    }
    return TYPE_LABELS[obj.type] || obj.type;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function timeText(at) {
    if (!at) return '時刻不明';
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return '時刻不明';
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' +
      pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' +
      pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function validateArchive(data) {
    if (!data || typeof data !== 'object') {
      return { ok: false, error: 'セッションの保存ファイルの形式が違います。保存したJSONファイルを選んでください。' };
    }
    if (data.format !== FORMAT) {
      return { ok: false, error: 'Ghost-Bandの保存ファイルではありません。保存したJSONファイルを選んでください。' };
    }
    if (data.version !== VERSION) {
      return { ok: false, error: '保存ファイルの版（' + data.version + '）に対応していません。' };
    }
    if (!Array.isArray(data.pages) || !Array.isArray(data.annotations) ||
        !Array.isArray(data.participants)) {
      return { ok: false, error: '保存ファイルにページ／注釈／参加者の一覧がありません。' };
    }
    for (const page of data.pages) {
      if (!page || !page.pageId || !page.canonicalUrl) {
        return { ok: false, error: '保存ファイルのページ情報が不足しています。' };
      }
    }
    for (const obj of data.annotations) {
      if (!obj || !ANNOTATION_TYPES.includes(obj.type)) {
        return { ok: false, error: '保存ファイルに未知の注釈の種類が含まれています。' };
      }
      if (obj.type === 'line' &&
          ![obj.fx1, obj.fy1, obj.fx2, obj.fy2]
            .every((v) => typeof v === 'number')) {
        return { ok: false, error: '保存ファイルの線の情報が不足しています。' };
      }
    }
    return { ok: true };
  }

  // One annotation in save-file shape. The background worker and
  // the participant page both build archives; this conversion is
  // the single place a field is added or renamed.
  function archiveAnnotation(obj) {
    return {
      id: obj.id,
      pageId: obj.pageId,
      ownerId: obj.ownerId,
      ownerName: obj.ownerName || null,
      color: obj.color || null,
      type: obj.type,
      x: obj.x, y: obj.y, w: obj.w, h: obj.h,
      text: obj.text || '',
      symbol: obj.symbol || null,
      lineStyle: obj.lineStyle || null,
      arrow: obj.arrow || null,
      fx1: obj.fx1, fy1: obj.fy1, fx2: obj.fx2, fy2: obj.fy2,
      groupId: obj.groupId || null,
      createdAt: obj.createdAt || null,
      resolved: !!obj.resolved,
      resolvedBy: obj.resolvedBy || null,
      resolvedAt: obj.resolvedAt || null,
      carriedOver: !!obj.carriedOver,
    };
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function archiveFilename(archive, ext) {
    const d = new Date(archive.endedAt || archive.startedAt || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + pad(d.getMonth() + 1) +
      pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
    const first = (archive.pages || []).find((p) => p.title);
    // ASCII-only slug: some download paths drop the whole name
    // (extension included) when it carries non-ASCII title text.
    const slug = first
      ? String(first.title).replace(/[^A-Za-z0-9 _-]/g, '')
          .trim().replace(/\s+/g, '-').slice(0, 30)
      : '';
    const title = slug ? '-' + slug : '';
    return 'ghost-band-' + stamp + title + '.' + ext;
  }

  // One annotation as an SVG element over a 1000x1000 viewBox that is
  // stretched to the screenshot box (preserveAspectRatio="none"), so
  // relative coordinates map directly. Stroke width is in viewBox
  // units; vector-effect keeps it readable at any display size.
  function annotationSvg(obj, options) {
    const x = (Number(obj.x) || 0) * 1000;
    const y = (Number(obj.y) || 0) * 1000;
    const w = Math.max(1, (Number(obj.w) || 0) * 1000);
    const h = Math.max(1, (Number(obj.h) || 0) * 1000);
    const color = /^#[0-9a-f]{6}$/i.test(obj.color || '')
      ? obj.color : '#e53935';
    const opacity = obj.resolved ? ' opacity="0.35"' : '';
    const dash = obj.carriedOver ? ' stroke-dasharray="8 5"' : '';
    const common = ' fill="' + color + '" stroke="' + color + '"' +
      ' stroke-width="3" vector-effect="non-scaling-stroke"' + dash + opacity;
    let shape = '';
    if (obj.type === 'ellipse') {
      shape = '<ellipse cx="' + (x + w / 2) + '" cy="' + (y + h / 2) +
        '" rx="' + (w / 2) + '" ry="' + (h / 2) +
        '" fill-opacity="0.12"' + common + '/>';
    } else if (obj.type === 'marker') {
      // fill must be set explicitly: without it SVG defaults to
      // black, so the marker rendered gray in the record HTML
      // while the screen/PNG showed the participant color
      // (real-device report 2026-12-23).
      shape = '<rect x="' + x + '" y="' + y + '" width="' + w +
        '" height="' + h + '" fill="' + color +
        '" fill-opacity="0.35" stroke="none"' + opacity + '/>';
    } else if (obj.type === 'line') {
      const fx1 = typeof obj.fx1 === 'number' ? obj.fx1 : 0;
      const fy1 = typeof obj.fy1 === 'number' ? obj.fy1 : 0;
      const fx2 = typeof obj.fx2 === 'number' ? obj.fx2 : 1;
      const fy2 = typeof obj.fy2 === 'number' ? obj.fy2 : 1;
      const x1 = x + fx1 * w; const y1 = y + fy1 * h;
      const x2 = x + fx2 * w; const y2 = y + fy2 * h;
      const dashAttr = obj.lineStyle === 'dashed'
        ? ' stroke-dasharray="14 10"'
        : obj.lineStyle === 'dotted'
          ? ' stroke-dasharray="0.1 10" stroke-linecap="round"' : '';
      const arrowHead = (tx, ty, fx, fy) => {
        const angle = Math.atan2(ty - fy, tx - fx);
        const len = 34;
        return [2.65, -2.65].map((spread) =>
          '<line x1="' + tx + '" y1="' + ty + '" x2="' +
          (tx + len * Math.cos(angle + spread)).toFixed(1) +
          '" y2="' + (ty + len * Math.sin(angle + spread)).toFixed(1) +
          '" stroke="' + color + '" stroke-width="3" ' +
          'vector-effect="non-scaling-stroke"' + opacity + '/>').join('');
      };
      shape = '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 +
        '" y2="' + y2 + '" stroke="' + color + '" stroke-width="3" ' +
        'vector-effect="non-scaling-stroke"' + dashAttr + opacity + '/>' +
        (obj.arrow === 'end' || obj.arrow === 'both'
          ? arrowHead(x2, y2, x1, y1) : '') +
        (obj.arrow === 'both' ? arrowHead(x1, y1, x2, y2) : '');
    } else if (obj.type === 'symbol') {
      // Same 100x100 path as the canvas, centred square in the box.
      const kind = symbolOf(obj);
      const side = Math.min(w, h);
      const tx = x + (w - side) / 2;
      const ty = y + (h - side) / 2;
      const fill = kind.mode === 'stroke'
        ? ' fill="none"'
        : ' fill="' + color + '" fill-opacity="' +
          (kind.fillAlpha || 0.85) + '" fill-rule="evenodd"';
      shape = '<path d="' + kind.path + '" transform="translate(' +
        tx.toFixed(1) + ' ' + ty.toFixed(1) + ') scale(' +
        (side / 100).toFixed(4) + ')"' + fill +
        ' stroke="' + color + '" stroke-width="' +
        (kind.mode === 'stroke' ? 12 : 6) +
        '" stroke-linecap="round" stroke-linejoin="round"' +
        dash + opacity + '/>';
    } else if (obj.type === 'sticky') {
      shape = '<rect x="' + x + '" y="' + y + '" width="' + w +
        '" height="' + h + '" fill-opacity="0.25"' + common + '/>' +
        '<rect x="' + x + '" y="' + y + '" width="' + w +
        '" height="' + Math.min(28, h * 0.18) + '" fill="' + color +
        '"' + opacity + '/>';
    } else if (obj.type === 'rect') {
      shape = '<rect x="' + x + '" y="' + y + '" width="' + w +
        '" height="' + h + '" fill-opacity="0.12"' + common + '/>';
    }
    const resolvedTag = obj.resolved
      ? '<text x="' + x + '" y="' + (y + h + 24) +
        '" font-size="24" font-weight="bold" fill="#616161">' +
        '解決済み</text>'
      : '';
    const carriedTag = obj.carriedOver
      ? '<text x="' + (x + w) + '" y="' + Math.max(14, y - 6) +
        '" font-size="24" font-weight="bold" text-anchor="end" fill="' +
        color + '">前回以前</text>'
      : '';
    // Lines/markers hug the text: the name goes beside the start
    // (left, or right of the end near the left edge), matching the
    // canvas, instead of over the text above. Grouped lines are
    // labelled once by the caller via options.label.
    let label = '';
    if (obj.ownerName && !(options && options.label === false)) {
      if (obj.type === 'line' || obj.type === 'marker') {
        const ly = y + h / 2 + 9;
        // Rough text width in viewBox units (26px font); only
        // used to decide whether the left side has room.
        const estW = String(obj.ownerName).length * 26;
        if (x - estW - 8 >= 0) {
          label = '<text x="' + (x - 8) + '" y="' + ly +
            '" font-size="26" text-anchor="end" fill="' + color +
            '"' + opacity + '>' + escapeHtml(obj.ownerName) +
            '</text>';
        } else if (x + w + 8 + estW <= 1000) {
          label = '<text x="' + (x + w + 8) + '" y="' + ly +
            '" font-size="26" fill="' + color + '"' + opacity +
            '>' + escapeHtml(obj.ownerName) + '</text>';
        } else {
          // Neither side fits: above, clamped inside the figure,
          // matching shapes.js labelRect.
          const lx = Math.max(0, Math.min(x, 1000 - estW));
          label = '<text x="' + lx + '" y="' +
            Math.max(14, y - 6) + '" font-size="26" fill="' +
            color + '"' + opacity + '>' +
            escapeHtml(obj.ownerName) + '</text>';
        }
      } else {
        label = '<text x="' + x + '" y="' + Math.max(14, y - 6) +
          '" font-size="26" fill="' + color + '"' + opacity + '>' +
          escapeHtml(obj.ownerName) + '</text>';
      }
    }
    return shape + label + resolvedTag + carriedTag;
  }

  // A grouped annotation (a wrapped quote's lines) is one
  // annotation in the record too: one label on the figure, one
  // row/line in the table and minutes, not one per visual line.
  function groupedOnce(objs) {
    const bearers = Shapes && Shapes.labelBearerIds
      ? Shapes.labelBearerIds(objs) : null;
    const seen = new Set();
    const out = [];
    for (const obj of objs) {
      if (!obj.groupId) {
        out.push(obj);
        continue;
      }
      const key = obj.groupId + '|' + (obj.ownerId || '') + '|' +
        (obj.pageId || '');
      if (seen.has(key)) continue;
      seen.add(key);
      const bearer = bearers
        ? objs.find((o) => bearers.has(o.id) &&
            o.groupId === obj.groupId &&
            (o.ownerId || '') === (obj.ownerId || ''))
        : obj;
      const members = objs.filter((o) =>
        o.groupId === obj.groupId &&
        (o.ownerId || '') === (obj.ownerId || '') &&
        (o.pageId || '') === (obj.pageId || ''));
      const resolvedCount = members.filter(
        (o) => o.resolved).length;
      // The group's state is the whole group's, not the bearer
      // line's: resolved only when every line is, mixed otherwise
      // (the count rides along for the record text).
      out.push({
        ...(bearer || obj),
        resolved: resolvedCount === members.length,
        groupResolvedCount: resolvedCount,
        groupTotal: members.length,
      });
    }
    return out;
  }

  function stateText(obj) {
    if (obj.groupTotal > 1 &&
        obj.groupResolvedCount > 0 &&
        obj.groupResolvedCount < obj.groupTotal) {
      return '一部解決済み（' + obj.groupResolvedCount + '/' +
        obj.groupTotal + '行）';
    }
    return obj.resolved
      ? '解決済み（' + (obj.resolvedBy || '') + ' ' +
        timeText(obj.resolvedAt) + '）'
      : '未解決';
  }

  const PRESENCE_LABELS = {
    joined: '参加', rejoined: '再参加',
    left: '退席', disconnected: '切断',
    'meeting-ended': 'セッション終了で切断',
  };

  function buildRecordHtml(archive, options) {
    const pages = archive.pages || [];
    const annotations = archive.annotations || [];
    const participants = archive.participants || [];
    const byPage = new Map();
    for (const obj of annotations) {
      if (!byPage.has(obj.pageId)) byPage.set(obj.pageId, []);
      byPage.get(obj.pageId).push(obj);
    }
    const rosterRows = participants.map((person) => {
      const events = (person.events || []).map((ev) =>
        escapeHtml(PRESENCE_LABELS[ev.kind] || ev.kind) + ' ' +
        escapeHtml(timeText(ev.at))).join(' ／ ');
      return '<tr><td><span class="swatch" style="background:' +
        escapeHtml(person.color || '#999') + '"></span>' +
        escapeHtml(person.name || '名前未定') + '</td><td>' +
        escapeHtml(events || '—') + '</td></tr>';
    }).join('\n');
    const pageSections = pages.map((page, index) => {
      const objs = byPage.get(page.pageId) || [];
      const bearers = Shapes && Shapes.labelBearerIds
        ? Shapes.labelBearerIds(objs) : null;
      const figure = page.screenshot
        ? '<div class="figure"><img alt="共有画面" src="' +
          escapeHtml(page.screenshot) + '">' +
          '<svg viewBox="0 0 1000 1000" preserveAspectRatio="none">' +
          objs.map((obj) => annotationSvg(obj, {
            // Sticky notes keep their label in SVG: unlike the
            // canvas header, the SVG shape carries no name text.
            label: obj.type === 'sticky' || !bearers ||
              bearers.has(obj.id),
          })).join('') + '</svg></div>'
        : '<p class="note">このページの静止画は保存されていません。</p>';
      const rows = groupedOnce(objs).map((obj) =>
        '<tr' + (obj.resolved ? ' class="resolved"' : '') + '><td>' +
        '<span class="swatch" style="background:' +
        escapeHtml(obj.color || '#999') + '"></span>' +
        escapeHtml(obj.ownerName || '名前未定') + '</td><td>' +
        escapeHtml(typeLabel(obj)) + '</td><td>' +
        escapeHtml(obj.text || '') + '</td><td>' +
        escapeHtml(timeText(obj.createdAt)) + '</td><td>' +
        escapeHtml(stateText(obj)) +
        (obj.carriedOver ? '・前回以前から引き継ぎ' : '') +
        '</td></tr>').join('\n');
      return '<section><h2>' + (index + 1) + '. ' +
        escapeHtml(page.title || page.url || '') + '</h2>' +
        '<p class="note">' + escapeHtml(page.url || '') +
        (page.hiddenFromParticipants
          ? '（参加者側では非表示でした）' : '') + '</p>' +
        figure +
        (objs.length
          ? '<table><thead><tr><th>付けた人</th><th>種類</th>' +
            '<th>付箋の内容</th><th>付けた時刻</th><th>状態</th></tr></thead>' +
            '<tbody>' + rows + '</tbody></table>'
          : '<p class="note">注釈はありません。</p>') +
        '</section>';
    }).join('\n');
    return '<!DOCTYPE html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n' +
      '<title>Ghost-Band セッション記録 ' +
      escapeHtml(timeText(archive.startedAt)) + '</title>\n<style>\n' +
      'body{font-family:sans-serif;margin:24px;color:#263238;' +
      'background:#fff;line-height:1.6}' +
      'h1{font-size:20px}h2{font-size:16px;margin-top:32px}' +
      '.note{color:#607d8b;font-size:13px}' +
      '.figure{position:relative;max-width:1100px;border:1px solid #cfd8dc}' +
      '.figure img{display:block;width:100%}' +
      '.figure svg{position:absolute;inset:0;width:100%;height:100%}' +
      'table{border-collapse:collapse;margin-top:12px;max-width:1100px}' +
      'th,td{border:1px solid #cfd8dc;padding:6px 10px;text-align:left;' +
      'font-size:14px;vertical-align:top}' +
      '.swatch{display:inline-block;width:12px;height:12px;' +
      'border-radius:3px;margin-right:6px;vertical-align:-1px}' +
      'tr.resolved{opacity:.55}' +
      '@media print{body{margin:0}section{break-inside:avoid;' +
      'page-break-inside:avoid}h2{break-after:avoid}' +
      '.figure{max-width:100%}table{max-width:100%;width:100%}}' +
      '@page{margin:12mm}' +
      '</style>\n</head>\n<body>\n' +
      '<h1>Ghost-Band セッション記録</h1>\n' +
      '<p>開始: ' + escapeHtml(timeText(archive.startedAt)) +
      ' ／ 終了: ' + escapeHtml(timeText(archive.endedAt)) +
      ' ／ 注釈 ' + annotations.length + '件</p>\n' +
      '<h2>参加者</h2>\n' +
      (participants.length
        ? '<table><thead><tr><th>名前</th><th>参加・退席・切断</th></tr>' +
          '</thead><tbody>' + rosterRows + '</tbody></table>'
        : '<p class="note">参加者の記録はありません。</p>') +
      '\n' + pageSections +
      '\n<p class="note">Ghost-Bandのセッションの保存ファイルから書き出した記録です。' +
      '画面はセッション終了時点の最後の静止画で、注釈はその上に重ねて表示しています。</p>\n' +
      (options && options.autoPrint
        ? '<script>window.addEventListener("load",function(){' +
          'setTimeout(function(){window.print();},300);});</' + 'script>\n'
        : '') +
      '</body>\n</html>\n';
  }


  // Markdown minutes: annotations as text, page by page, so the
  // result pastes into Loop or a memo as-is. Sticky text is kept
  // whole (multi-line as a blockquote); shapes without text still
  // appear as one checklist line with owner, type, state and time.
  function buildMarkdown(archive) {
    const pages = archive.pages || [];
    const annotations = archive.annotations || [];
    const participants = archive.participants || [];
    const byPage = new Map();
    for (const obj of annotations) {
      if (!byPage.has(obj.pageId)) byPage.set(obj.pageId, []);
      byPage.get(obj.pageId).push(obj);
    }
    const lines = [];
    lines.push('# Ghost-Band セッションメモ');
    lines.push('');
    lines.push('- 開始: ' + timeText(archive.startedAt));
    lines.push('- 終了: ' + timeText(archive.endedAt));
    lines.push('- 注釈: ' + annotations.length + '件');
    if (participants.length) {
      lines.push('- 参加者: ' + participants.map((person) =>
        person.name || '名前未定').join('、'));
    }
    lines.push('');
    pages.forEach((page, index) => {
      lines.push('## ' + (index + 1) + '. ' +
        (page.title || page.url || ''));
      if (page.url || page.hiddenFromParticipants) lines.push('');
      if (page.url) lines.push(page.url +
        (page.hiddenFromParticipants
          ? '（参加者側では非表示でした）' : ''));
      else if (page.hiddenFromParticipants) {
        lines.push('（参加者側では非表示でした）');
      }
      lines.push('');
      const objs = byPage.get(page.pageId) || [];
      if (!objs.length) {
        lines.push('注釈はありません。');
        lines.push('');
        return;
      }
      for (const obj of groupedOnce(objs)) {
        const state = stateText(obj);
        lines.push('- [' + (obj.resolved ? 'x' : ' ') + '] ' +
          (obj.ownerName || '名前未定') + '・' +
          (typeLabel(obj)) + '・' + state +
          '・' + timeText(obj.createdAt) +
          (obj.carriedOver ? '・前回以前から引き継ぎ' : ''));
        if (obj.text) {
          for (const textLine of String(obj.text).split('\n')) {
            lines.push('  > ' + textLine);
          }
        }
      }
      lines.push('');
    });
    lines.push('Ghost-Bandのセッション記録から書き出したメモです。' +
      '画面そのものはPDF／記録HTMLで確認してください。');
    lines.push('');
    return lines.join('\n');
  }

  const api = {
    FORMAT, VERSION, TYPE_LABELS, ANNOTATION_TYPES, escapeHtml,
    timeText, typeLabel, validateArchive, archiveAnnotation,
    downloadBlob, archiveFilename, annotationSvg, buildRecordHtml,
    buildMarkdown,
  };
  global.MPArchive = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
