import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { avatarImageSize } from './public/avatars.js';

const signature = Buffer.from([137,80,78,71,13,10,26,10]);
const maxBytes = 69_632;

function chunk(type, data) {
  const packed = Buffer.alloc(12 + data.length);
  packed.writeUInt32BE(data.length,0);
  packed.write(type,4,'ascii');
  data.copy(packed,8);
  packed.writeUInt32BE(crc32(packed.subarray(4,8 + data.length)),8 + data.length);
  return packed;
}

// Keep only the pixel data from a small, non-interlaced RGB/RGBA PNG.
export function normalizeAvatar(encoded) {
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxBytes / 3) * 4) return null;
  const png = Buffer.from(encoded,'base64');
  if (png.length > maxBytes || png.toString('base64') !== encoded || !png.subarray(0,8).equals(signature)) return null;
  if (png.length < 45 || png.readUInt32BE(8) !== 13 || png.toString('ascii',12,16) !== 'IHDR') return null;
  const header = png.subarray(16,29);
  const [depth,color,compression,filter,interlace] = header.subarray(8);
  if (header.readUInt32BE(0) !== avatarImageSize || header.readUInt32BE(4) !== avatarImageSize ||
      depth !== 8 || (color !== 2 && color !== 6) || compression || filter || interlace) return null;
  if (crc32(png.subarray(12,29)) !== png.readUInt32BE(29)) return null;

  const imageData = [];
  let ended = false;
  for (let offset = 33; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > png.length) return null;
    const type = png.toString('latin1',offset + 4,offset + 8);
    if (type === 'IDAT') {
      if (crc32(png.subarray(offset + 4,end - 4)) !== png.readUInt32BE(end - 4)) return null;
      imageData.push(png.subarray(offset + 8,end - 4));
    } else if (type === 'IEND') {
      ended = length === 0 && end === png.length && crc32('IEND') === png.readUInt32BE(end - 4);
      break;
    } else if (!/^[a-z][A-Za-z]{3}$/.test(type)) {
      return null;
    }
    offset = end;
  }
  if (!ended || !imageData.length) return null;
  const rowBytes = 1 + avatarImageSize * (color === 6 ? 4 : 3);
  const expectedBytes = rowBytes * avatarImageSize;
  try {
    const pixels = inflateSync(Buffer.concat(imageData),{maxOutputLength:expectedBytes});
    if (pixels.length !== expectedBytes) return null;
    for (let row = 0; row < avatarImageSize; row++) {
      if (pixels[row * rowBytes] > 4) return null;
    }
    const clean = Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
    return clean.length <= maxBytes ? clean.toString('base64') : null;
  } catch {
    return null;
  }
}
