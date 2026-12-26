// Builds releases/Ghost-Band-v<version>.zip: the extension as a loadable
// unpacked folder, for the GitHub Release asset (base-release attaches
// releases/*.zip). Node standard library only (zlib deflate + own CRC32),
// so `npm run build` works with no dependencies installed.
//
// Included: manifest.json, root *.js/*.css/*.html, icons/**, README.md,
// LICENSE, CHANGELOG.md, the generated participant-standalone.html
// (the host's participant-file download fetches it from the extension,
// so the zip must carry it; `npm run build` generates it first), and
// skills/** (the agent-participation skill, so a zip user can hand
// the request text to an agent and it can actually run).
// ghost-band-config.js holds only public settings. Never included:
// the legacy pusher-config.js (held the real secret).
// Run: node tools/build-release.js
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const FORBIDDEN = new Set(['pusher-config.js']);

function collect() {
  const files = [];
  for (const name of fs.readdirSync(root).sort()) {
    if (FORBIDDEN.has(name)) continue;
    if (/\.(js|css|html)$/.test(name) || name === 'manifest.json' ||
        name === 'README.md' || name === 'LICENSE' || name === 'CHANGELOG.md') {
      files.push(name);
    }
  }
  const iconsDir = path.join(root, 'icons');
  for (const name of fs.readdirSync(iconsDir).sort()) {
    files.push('icons/' + name);
  }
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir),
        { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name))) {
      const rel = dir + '/' + entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) files.push(rel);
    }
  };
  walk('skills');
  return files;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let crc = -1;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

// Fixed DOS timestamp (1980-01-01) so the zip is reproducible.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed (deflate)
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    chunks.push(local, nameBuf, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const files = collect();
for (const name of files) {
  if (FORBIDDEN.has(path.basename(name))) {
    throw new Error('refusing to package forbidden file: ' + name);
  }
}
if (!files.includes('manifest.json') || !files.includes('ghost-band-config.js') ||
    !files.includes('participant-standalone.html') ||
    !files.includes('skills/ghost-band-agent/SKILL.md') ||
    !files.includes('skills/ghost-band-agent/scripts/agent-join.mjs')) {
  throw new Error('release file list is missing manifest.json, ' +
    'ghost-band-config.js, participant-standalone.html, or the ' +
    'agent skill (run node tools/build-standalone.js first)');
}
const entries = files.map((name) => ({
  name,
  data: fs.readFileSync(path.join(root, name)),
}));
const outDir = path.join(root, 'releases');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, 'Ghost-Band-v' + manifest.version + '.zip');
fs.writeFileSync(out, buildZip(entries));
console.log('wrote', out, fs.statSync(out).size, 'bytes,', entries.length, 'files');
for (const { name } of entries) console.log('  ' + name);
