/* Writes a plain PNG of any size, with one colour per number so every file is different. */
const zlib = require("zlib");

const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = b => (b.reduce((c, v) => table[(c ^ v) & 255] ^ (c >>> 8), 0xFFFFFFFF) ^ 0xFFFFFFFF) >>> 0;
function chunk(name, data){
  const body = Buffer.concat([Buffer.from(name), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
  return out;
}
module.exports = function png(w, h, seed){
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const colour = [(seed * 67) % 256, (seed * 131) % 256, (seed * 29 + 90) % 256];
  const line = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) line.set(x % 100 < 8 ? [255, 255, 255] : colour, 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", head),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(Array(h).fill(line)))), chunk("IEND", Buffer.alloc(0))]);
};
