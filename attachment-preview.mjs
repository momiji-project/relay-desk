export const attachmentPreviewMaxBytes = 8 * 1024;
export const attachmentPreviewMaxWidth = 192;
export const attachmentPreviewMaxHeight = 128;
export const attachmentPreviewLifetime = 180 * 24 * 60 * 60 * 1000;

const frameMarkers = new Set([0xc0,0xc1,0xc2]);

// Validate the complete JPEG container, not only its magic bytes. The browser creates
// these previews through canvas, so baseline/extended/progressive 8-bit JPEG frames are
// sufficient and keep the accepted surface deliberately small.
export function inspectAttachmentPreview(body) {
  if (!Buffer.isBuffer(body) || body.length < 14 || body.length > attachmentPreviewMaxBytes ||
      body[0] !== 0xff || body[1] !== 0xd8) return null;

  let offset = 2;
  let pendingMarker = null;
  let frame = null;
  let scans = 0;
  while (pendingMarker !== null || offset < body.length) {
    let marker = pendingMarker;
    pendingMarker = null;
    if (marker === null) {
      if (body[offset++] !== 0xff) return null;
      while (offset < body.length && body[offset] === 0xff) offset++;
      if (offset >= body.length) return null;
      marker = body[offset++];
    }

    if (marker === 0xd9) {
      return frame && scans > 0 && offset === body.length ? frame : null;
    }
    if (marker === 0xd8 || marker === 0x00 || marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7) || marker === 0xdc) return null;
    if (offset + 2 > body.length) return null;
    const length = body.readUInt16BE(offset);
    if (length < 2 || offset + length > body.length) return null;
    const end = offset + length;

    if (frameMarkers.has(marker)) {
      if (frame || length < 11) return null;
      const precision = body[offset + 2];
      const height = body.readUInt16BE(offset + 3);
      const width = body.readUInt16BE(offset + 5);
      const components = body[offset + 7];
      if (precision !== 8 || !width || !height || width > attachmentPreviewMaxWidth ||
          height > attachmentPreviewMaxHeight || ![1,3,4].includes(components) ||
          length !== 8 + 3 * components) return null;
      frame = {width,height};
    } else if ((marker >= 0xc0 && marker <= 0xcf) &&
        ![0xc4,0xc8,0xcc].includes(marker)) {
      // Reject unsupported lossless/differential/arithmetic frame encodings.
      return null;
    }

    if (marker !== 0xda) {
      offset = end;
      continue;
    }
    if (!frame || length < 8) return null;
    const components = body[offset + 2];
    if (components < 1 || components > 4 || length !== 6 + 2 * components) return null;
    scans++;
    offset = end;

    let found = false;
    while (offset < body.length) {
      if (body[offset++] !== 0xff) continue;
      while (offset < body.length && body[offset] === 0xff) offset++;
      if (offset >= body.length) return null;
      const next = body[offset++];
      if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) continue;
      pendingMarker = next;
      found = true;
      break;
    }
    if (!found) return null;
  }
  return null;
}
