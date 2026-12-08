/**
 * Concatenated-frame zstd decompression. DSH (and a few other clients) append
 * one independently decodable zstd frame per write, so a single-frame decoder
 * only returns the first line. We split the frames structurally and decompress
 * each one, then concatenate.
 */

import { zstdDecompress } from 'node:zlib';
import { promisify } from 'node:util';

const zstdDecompressAsync = promisify(zstdDecompress);
const ZSTD_MAGIC = 4247762216;

/** Locate complete zstd frames in a concatenated-frame buffer. */
export function scanZstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) break;
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) break;
    offset += 4;
    if (offset === buffer.length) break;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) break;
    offset += remainingHeaderBytes;
    let torn = false;
    for (;;) {
      if (buffer.length - offset < 3) { torn = true; break; }
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockSize = blockHeader >>> 3;
      const payloadBytes = ((blockHeader >>> 1) & 3) === 1 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) { torn = true; break; }
      offset += payloadBytes;
      if (lastBlock) break;
    }
    if (torn) break;
    if (checksum) {
      if (buffer.length - offset < 4) break;
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return frames;
}

export async function decompressZstdFrames(buffer) {
  const frames = scanZstdFrames(buffer);
  if (frames.length === 0) return Buffer.alloc(0);
  const parts = [];
  for (const frame of frames) {
    parts.push(await zstdDecompressAsync(buffer.subarray(frame.start, frame.end)));
  }
  return Buffer.concat(parts);
}
