// Reads the files of a zip archive held in memory. Nothing is written to disk.
import { inflateRawSync } from "node:zlib";

const MAX = 1_000_000_000;

export function unzip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("The downloaded file is not a complete zip archive.");
  const files = [];
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("The downloaded zip archive is damaged.");
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLength = buf.readUInt16LE(at + 28), local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), packed = buf.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error("The downloaded zip archive uses a compression that is not supported.");
    files.push({ name, data: method ? inflateRawSync(packed, { maxOutputLength: MAX }) : packed });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return files;
}
