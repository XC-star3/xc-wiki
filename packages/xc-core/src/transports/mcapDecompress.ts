import type { McapTypes } from '@mcap/core';
import { decompress as fzstdDecompress } from 'fzstd';

const LZ4_MAGIC = 0x184d2204;

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

/**
 * Pure-JS LZ4 Frame decoder for MCAP chunks compressed with `"lz4"`.
 * Supports standard LZ4 Frame Format (block checksums, content size, dict id,
 * uncompressed blocks, and overlapping LZ4 match copies).
 */
export function decompressLz4Frame(input: Uint8Array, expectedSize?: number): Uint8Array {
  if (input.byteLength < 7) {
    throw new Error('LZ4 frame truncated');
  }
  let pos = 0;
  const magic = readUint32LE(input, pos);
  pos += 4;
  if (magic !== LZ4_MAGIC) {
    throw new Error(`Invalid LZ4 frame magic: 0x${magic.toString(16)}`);
  }

  const flg = input[pos++]!;
  const version = (flg >> 6) & 0x03;
  if (version !== 1) {
    throw new Error(`Unsupported LZ4 frame version: ${version}`);
  }
  const hasBlockChecksum = (flg & 0x10) !== 0;
  const hasContentSize = (flg & 0x08) !== 0;
  const hasDictId = (flg & 0x01) !== 0;

  // BD byte
  pos += 1;

  let contentSize = expectedSize ?? 0;
  if (hasContentSize) {
    if (pos + 8 > input.byteLength) {
      throw new Error('LZ4 frame truncated reading content size');
    }
    const low = readUint32LE(input, pos);
    const high = readUint32LE(input, pos + 4);
    contentSize = high * 0x1_0000_0000 + low;
    pos += 8;
  }

  if (hasDictId) {
    pos += 4;
  }

  // Header checksum byte
  if (pos >= input.byteLength) {
    throw new Error('LZ4 frame truncated reading header checksum');
  }
  pos += 1;

  let out = new Uint8Array(contentSize > 0 ? contentSize : Math.max(4096, input.byteLength * 2));
  let outPos = 0;

  const ensureCapacity = (needed: number) => {
    if (outPos + needed <= out.byteLength) return;
    let nextLen = Math.max(out.byteLength * 2, outPos + needed);
    if (nextLen < 64) nextLen = 64;
    const next = new Uint8Array(nextLen);
    next.set(out.subarray(0, outPos));
    out = next;
  };

  while (pos + 4 <= input.byteLength) {
    const rawBlockSize = readUint32LE(input, pos);
    pos += 4;
    if (rawBlockSize === 0) {
      return out.subarray(0, outPos);
    }

    const isUncompressed = (rawBlockSize & 0x8000_0000) !== 0;
    const blockLen = rawBlockSize & 0x7fff_ffff;
    if (pos + blockLen > input.byteLength) {
      throw new Error('LZ4 block extends past end of input');
    }
    const blockEnd = pos + blockLen;

    if (isUncompressed) {
      ensureCapacity(blockLen);
      out.set(input.subarray(pos, blockEnd), outPos);
      outPos += blockLen;
      pos = blockEnd;
    } else {
      while (pos < blockEnd) {
        const token = input[pos++]!;
        let litLen = token >>> 4;
        if (litLen === 15) {
          let byteVal = 255;
          while (pos < blockEnd && byteVal === 255) {
            byteVal = input[pos++]!;
            litLen += byteVal;
          }
        }
        if (pos + litLen > blockEnd) {
          throw new Error('LZ4 literal length exceeds block bounds');
        }
        ensureCapacity(litLen);
        if (litLen > 0) {
          out.set(input.subarray(pos, pos + litLen), outPos);
          outPos += litLen;
          pos += litLen;
        }
        if (pos >= blockEnd) break;

        if (pos + 2 > blockEnd) {
          throw new Error('LZ4 match offset truncated');
        }
        const offset = input[pos]! | (input[pos + 1]! << 8);
        pos += 2;
        if (offset === 0 || offset > outPos) {
          throw new Error(`Invalid LZ4 match offset: ${offset} at output ${outPos}`);
        }

        let matchLen = (token & 0x0f) + 4;
        if ((token & 0x0f) === 15) {
          let byteVal = 255;
          while (pos < blockEnd && byteVal === 255) {
            byteVal = input[pos++]!;
            matchLen += byteVal;
          }
        }

        ensureCapacity(matchLen);
        let matchPos = outPos - offset;
        for (let i = 0; i < matchLen; i++) {
          out[outPos++] = out[matchPos++]!;
        }
      }
    }

    if (hasBlockChecksum) {
      pos += 4;
    }
  }

  return out.subarray(0, outPos);
}

/**
 * Default MCAP chunk `decompressHandlers` supporting `zstd` (via `fzstd`)
 * and `lz4` (via pure-JS LZ4 Frame decoder) for ROS 2 rosbag2 `.mcap` logs.
 */
export function createDefaultMcapDecompressHandlers(): McapTypes.DecompressHandlers {
  return {
    zstd: (buffer: Uint8Array, decompressedSize: bigint): Uint8Array => {
      const targetLen = Number(decompressedSize);
      const output = Number.isFinite(targetLen) && targetLen > 0 ? new Uint8Array(targetLen) : undefined;
      return fzstdDecompress(buffer, output);
    },
    lz4: (buffer: Uint8Array, decompressedSize: bigint): Uint8Array => {
      const targetLen = Number(decompressedSize);
      return decompressLz4Frame(buffer, Number.isFinite(targetLen) && targetLen > 0 ? targetLen : undefined);
    },
  };
}
