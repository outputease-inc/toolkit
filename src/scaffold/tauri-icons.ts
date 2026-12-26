import { deflateSync } from "node:zlib";
import type { RenderedFile } from "./renderer";

/**
 * Placeholder bundle icons for a Tauri scaffold. At compile time
 * `tauri::generate_context!()` embeds the window icon from `bundle.icon` (the `.ico` on
 * Windows, a PNG elsewhere, which must be RGBA) and `tauri-build` needs the `.ico` on
 * Windows, so a scaffold without icons does not compile. These are flat grey squares,
 * built in code so the toolkit ships no binary template; `tauri icon <source.png>`
 * replaces them.
 */

/** The CRC-32 table (polynomial 0xEDB88320) PNG chunks are checked with. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: data length (u32 BE), type, data, then the CRC-32 of type and data. */
function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  chunk.set(data, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const GREY_RGBA = Uint8Array.of(128, 128, 128, 255);

/** A `size`×`size` RGBA 8-bit PNG of one flat grey. */
export function buildPlaceholderPng(size: number): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA; compression, filter and interlace stay 0
  // Each scanline is a filter-type byte (0, none) followed by its pixels.
  const stride = 1 + size * 4;
  const raw = Buffer.alloc(size * stride);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) raw.set(GREY_RGBA, y * stride + 1 + x * 4);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

/** A Windows ICO holding one PNG-compressed 256px entry. Its fields are little-endian. */
export function buildIco(png256: Uint8Array): Uint8Array {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); // reserved
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(1, 4); // one image
  // Entry: width and height 0 (meaning 256), no palette, reserved 0.
  head.writeUInt16LE(1, 10); // colour planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(png256.length, 14); // image size
  head.writeUInt32LE(22, 18); // image offset: right after this header
  return Buffer.concat([head, png256]);
}

/** A macOS ICNS holding one `ic07` (128px PNG) entry. Its lengths are big-endian. */
export function buildIcns(png128: Uint8Array): Uint8Array {
  const head = Buffer.alloc(16);
  head.write("icns", 0, "ascii");
  head.writeUInt32BE(16 + png128.length, 4); // file length
  head.write("ic07", 8, "ascii");
  head.writeUInt32BE(8 + png128.length, 12); // entry length, its own header included
  return Buffer.concat([head, png128]);
}

/** The five icons `tauri.conf.json` lists under `bundle.icon`, base64-encoded. */
export function tauriIconFiles(): RenderedFile[] {
  const png32 = buildPlaceholderPng(32);
  const png128 = buildPlaceholderPng(128);
  const png256 = buildPlaceholderPng(256);
  const icons: [string, Uint8Array][] = [
    ["32x32.png", png32],
    ["128x128.png", png128],
    ["128x128@2x.png", png256],
    ["icon.ico", buildIco(png256)],
    ["icon.icns", buildIcns(png128)],
  ];
  return icons.map(([name, bytes]) => ({
    relativePath: `src-tauri/icons/${name}`,
    content: Buffer.from(bytes).toString("base64"),
    encoding: "base64",
  }));
}
