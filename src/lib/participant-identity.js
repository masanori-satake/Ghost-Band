// Shared participant identity rules for the participant page and the
// host background worker. The host is the authority for color
// assignment: within one meeting, every participant (including a
// future agent participant) gets a color nobody else is using.
(function (global) {
  'use strict';

  // Sixteen readily distinguishable colors. The auto-assigned name is
  // color + animal; if the host assigns a different color because the
  // preferred one is taken, the default name follows the assigned
  // color. A name the participant typed themselves is never changed.
  const PALETTE = [
    { color: '#e53935', name: 'あかいキツネ' },
    { color: '#1e88e5', name: 'あおいフクロウ' },
    { color: '#43a047', name: 'みどりのカエル' },
    { color: '#fb8c00', name: 'だいだいのネコ' },
    { color: '#8e24aa', name: 'むらさきのリス' },
    { color: '#00acc1', name: 'みずいろのペンギン' },
    { color: '#d81b60', name: 'ももいろのウサギ' },
    { color: '#6d4c41', name: 'ちゃいろのクマ' },
    { color: '#3949ab', name: 'こんいろのカラス' },
    { color: '#c17900', name: 'きいろのヒヨコ' },
    { color: '#00897b', name: 'あおみどりのカメ' },
    { color: '#7cb342', name: 'きみどりのバッタ' },
    { color: '#f4511e', name: 'しゅいろのキンギョ' },
    { color: '#c2185b', name: 'あかむらさきのチョウ' },
    { color: '#546e7a', name: 'はいいろのゾウ' },
    { color: '#827717', name: 'オリーブいろのカメレオン' },
  ];

  function normalizeColor(color) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '').trim());
    return m ? '#' + m[1].toLowerCase() : null;
  }

  function paletteEntry(color) {
    const normalized = normalizeColor(color);
    return PALETTE.find((entry) => entry.color === normalized) || null;
  }

  // Name-entry mode: 'default' (prefilled) or 'blank' (must type).
  // The background falls back to 'default' for stored settings;
  // the participant page falls back to null (not yet known) so the
  // name gate waits instead of guessing.
  function normalizeNameEntryMode(mode, fallback) {
    if (mode === 'blank' || mode === 'default') return mode;
    return fallback === undefined ? 'default' : fallback;
  }

  function hslToHex(h, s, l) {
    const hue = ((h % 360) + 360) % 360 / 360;
    const sat = s / 100;
    const light = l / 100;
    const q = light < 0.5
      ? light * (1 + sat)
      : light + sat - light * sat;
    const p = 2 * light - q;
    const channel = (t) => {
      let x = t;
      if (x < 0) x += 1;
      if (x > 1) x -= 1;
      if (x < 1 / 6) return p + (q - p) * 6 * x;
      if (x < 1 / 2) return q;
      if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
      return p;
    };
    const hex = [channel(hue + 1 / 3), channel(hue), channel(hue - 1 / 3)]
      .map((v) => Math.round(v * 255).toString(16).padStart(2, '0'))
      .join('');
    return '#' + hex;
  }

  // Beyond the palette, generate further colors by walking the hue
  // wheel by the golden angle and cycling lightness, so each new
  // color stays as far as possible from the ones already handed out.
  // The default name stops claiming a color word it may not match
  // and becomes "<n>番の<animal>" instead.
  function overflowEntry(index, usedColors) {
    const lightness = [38, 50, 28, 44, 34];
    for (let step = 0; step < 720; step++) {
      const n = index + step;
      const color = hslToHex(
        n * 137.508, 68, lightness[n % lightness.length]);
      if (!usedColors.has(color)) {
        const animal = PALETTE[n % PALETTE.length].name.split('の').pop();
        return { color, name: (index + 1) + '番の' + animal };
      }
    }
    return { color: '#263238', name: (index + 1) + '番のクマ' };
  }

  // Pick the assignment for one owner. `usedColors` must contain the
  // colors of everyone currently present, everyone who left
  // annotations behind, and live reservations — but not this owner's
  // own existing color. A free preferred color is kept, so the same
  // browser normally returns in its familiar color.
  function chooseAssignment(preferredColor, usedColors, assignedCount) {
    const preferred = normalizeColor(preferredColor);
    if (preferred && !usedColors.has(preferred)) {
      const entry = paletteEntry(preferred);
      return {
        color: preferred,
        defaultName: entry ? entry.name : null,
      };
    }
    for (const entry of PALETTE) {
      if (!usedColors.has(entry.color)) {
        return { color: entry.color, defaultName: entry.name };
      }
    }
    const entry = overflowEntry(
      Math.max(PALETTE.length, assignedCount || 0), usedColors);
    return { color: entry.color, defaultName: entry.name };
  }

  global.MPIdentity = {
    PALETTE,
    normalizeColor,
    paletteEntry,
    normalizeNameEntryMode,
    chooseAssignment,
  };
})(typeof window !== 'undefined' ? window : globalThis);
