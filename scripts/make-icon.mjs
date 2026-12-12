// Draws icon.png (512×512): a rounded teal square with three rising white bars.
// Plain shapes only, no MPDX or Cru branding. Run once: node scripts/make-icon.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const N = 512, R = 96;
const bg = [22, 122, 128], fg = [255, 255, 255];
const bars = [[132, 300, 196, 400], [224, 220, 288, 400], [316, 130, 380, 400]]; // x0, y0, x1, y1
const px = Buffer.alloc(N * (N * 4 + 1));

const inRounded = (x, y) => {
  const cx = Math.min(Math.max(x, R), N - R), cy = Math.min(Math.max(y, R), N - R);
  return (x - cx) ** 2 + (y - cy) ** 2 <= R * R;
};
const inBar = (x, y) => bars.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1 && !(y < y0 + 16 && ((x - (x0 + 16)) ** 2 + (y - (y0 + 16)) ** 2 > 256) && x < x0 + 16) && !(y < y0 + 16 && x >= x1 - 16 && ((x - (x1 - 16)) ** 2 + (y - (y0 + 16)) ** 2 > 256)));

for (let y = 0; y < N; y++) {
  const row = y * (N * 4 + 1);
  px[row] = 0;
  for (let x = 0; x < N; x++) {
    const o = row + 1 + x * 4;
    if (!inRounded(x + 0.5, y + 0.5)) { px.writeUInt32BE(0, o); continue; }
    const c = inBar(x, y) ? fg : bg;
    px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
writeFileSync('icon.png', Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(px)), chunk('IEND', Buffer.alloc(0))]));
console.log('Wrote icon.png');
