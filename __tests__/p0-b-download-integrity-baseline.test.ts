/**
 * Batch P0-B fixture & unit suite (DEF-03, DEF-37).
 *
 * Tests `hasTopLevelIsoBmffBox` against real binary ISO-BMFF MP4 byte fixtures
 * (32-bit sizes, >= 16 MB 32-bit size with non-zero high byte, 64-bit
 * `size === 1` largesize, virtual 5 GiB sparse 64-bit MP4, EOF-spanning
 * `size === 0`, truncated boxes, fake `moov` embedded in `mdat`, malformed
 * headers, box-count cap, abort signal) and `validateTsTransfer` against
 * MPEG-TS packet fixtures.
 */

import {
  hasTopLevelIsoBmffBox,
  MAX_ISO_BMFF_BOXES,
  validateTsTransfer,
  type RangeReader,
} from '@/src/utils/downloadIntegrity';

const TS_PACKET = 188;

const ascii4 = (type: string): Uint8Array => {
  if (type.length !== 4) throw new Error(`Expected 4CC, got ${type}`);
  return Uint8Array.from(type, (c) => c.charCodeAt(0));
};

const makeBox = (type: string, payloadSize: number, fillByte = 0x11): Uint8Array => {
  const total = 8 + payloadSize;
  const out = new Uint8Array(total);
  out.fill(fillByte, 8);
  new DataView(out.buffer).setUint32(0, total, false);
  out.set(ascii4(type), 4);
  return out;
};

const makeExtendedBox = (
  type: string,
  payloadSize: number,
  fillByte = 0x22,
): Uint8Array => {
  const total = 16 + payloadSize;
  const out = new Uint8Array(total);
  out.fill(fillByte, 16);
  const view = new DataView(out.buffer);
  view.setUint32(0, 1, false);
  out.set(ascii4(type), 4);
  view.setBigUint64(8, BigInt(total), false);
  return out;
};

const makeEofBox = (type: string, payloadSize: number, fillByte = 0x33): Uint8Array => {
  const out = new Uint8Array(8 + payloadSize);
  out.fill(fillByte, 8);
  new DataView(out.buffer).setUint32(0, 0, false);
  out.set(ascii4(type), 4);
  return out;
};

const makeFtyp = (): Uint8Array => {
  const payload = new Uint8Array(12);
  payload.set(ascii4('isom'), 0);
  new DataView(payload.buffer).setUint32(4, 0x200, false);
  payload.set(ascii4('isom'), 8);
  const out = new Uint8Array(20);
  new DataView(out.buffer).setUint32(0, out.length, false);
  out.set(ascii4('ftyp'), 4);
  out.set(payload, 8);
  return out;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
};

const readerForBuffer = (buf: Uint8Array) => {
  let bytesRead = 0;
  let calls = 0;
  const readRange: RangeReader = (offset, length) => {
    calls += 1;
    const end = Math.min(buf.length, offset + length);
    const slice = buf.subarray(offset, end);
    bytesRead += slice.length;
    return slice;
  };
  return {
    readRange,
    getBytesRead: () => bytesRead,
    getCalls: () => calls,
  };
};

describe('P0-B FIXTURE — DEF-03 bounded ISO-BMFF top-level box walker', () => {
  it('1. accepts fast-start MP4 (ftyp + 2 KB moov + mdat)', async () => {
    const file = concat(makeFtyp(), makeBox('moov', 2048), makeBox('mdat', 65536));
    const r = readerForBuffer(file);
    const res = await hasTopLevelIsoBmffBox(file.length, r.readRange, 'moov');
    expect(res).toEqual({ found: true, boxesInspected: 2, reason: 'found' });
    expect(r.getBytesRead()).toBeLessThanOrEqual(32);
  });

  it('2. accepts non-fast-start small MP4 (ftyp + mdat + 4 KB moov)', async () => {
    const file = concat(makeFtyp(), makeBox('mdat', 65536), makeBox('moov', 4096));
    const r = readerForBuffer(file);
    const res = await hasTopLevelIsoBmffBox(file.length, r.readRange, 'moov');
    expect(res).toEqual({ found: true, boxesInspected: 3, reason: 'found' });
    expect(r.getBytesRead()).toBeLessThanOrEqual(48);
  });

  it('3. accepts non-fast-start feature-length MP4 (512 KB moov > old 16 KB tail)', async () => {
    const file = concat(makeFtyp(), makeBox('mdat', 65536), makeBox('moov', 512 * 1024));
    const r = readerForBuffer(file);
    const res = await hasTopLevelIsoBmffBox(file.length, r.readRange, 'moov');
    expect(res).toEqual({ found: true, boxesInspected: 3, reason: 'found' });
    expect(r.getBytesRead()).toBeLessThanOrEqual(48);
  });

  it('4a. accepts extended-size MP4 (size === 1, 64-bit largesize moov in head and tail)', async () => {
    const headFile = concat(makeFtyp(), makeExtendedBox('moov', 4096), makeBox('mdat', 65536));
    expect(await hasTopLevelIsoBmffBox(headFile.length, readerForBuffer(headFile).readRange, 'moov')).toEqual({
      found: true,
      boxesInspected: 2,
      reason: 'found',
    });

    const tailFile = concat(makeFtyp(), makeBox('mdat', 65536), makeExtendedBox('moov', 4096));
    expect(await hasTopLevelIsoBmffBox(tailFile.length, readerForBuffer(tailFile).readRange, 'moov')).toEqual({
      found: true,
      boxesInspected: 3,
      reason: 'found',
    });
  });

  it('4b. accepts large 32-bit moov (>= 16 MB, high size byte 0x01)', async () => {
    const file = concat(makeFtyp(), makeBox('moov', 16 * 1024 * 1024), makeBox('mdat', 1024));
    expect(file[20]).toBe(0x01);
    const r = readerForBuffer(file);
    const res = await hasTopLevelIsoBmffBox(file.length, r.readRange, 'moov');
    expect(res).toEqual({ found: true, boxesInspected: 2, reason: 'found' });
    expect(r.getBytesRead()).toBeLessThanOrEqual(32);
  });

  it('4c. accepts EOF-spanning moov box (size === 0) and rejects EOF-spanning mdat without moov', async () => {
    const valid = concat(makeFtyp(), makeBox('mdat', 65536), makeEofBox('moov', 2048));
    expect(await hasTopLevelIsoBmffBox(valid.length, readerForBuffer(valid).readRange, 'moov')).toEqual({
      found: true,
      boxesInspected: 3,
      reason: 'found',
    });

    const noMoov = concat(makeFtyp(), makeEofBox('mdat', 65536));
    expect(await hasTopLevelIsoBmffBox(noMoov.length, readerForBuffer(noMoov).readRange, 'moov')).toEqual({
      found: false,
      boxesInspected: 2,
      reason: 'not_found',
    });
  });

  it('4d. walks a sparse 5 GiB extended-size MP4 using < 64 bytes read', async () => {
    const ftyp = makeFtyp();
    const mdatTotal = 5_000_000_000n;
    const mdatHeader = new Uint8Array(16);
    new DataView(mdatHeader.buffer).setUint32(0, 1, false);
    mdatHeader.set(ascii4('mdat'), 4);
    new DataView(mdatHeader.buffer).setBigUint64(8, mdatTotal, false);
    const moovHeader = new Uint8Array(16);
    new DataView(moovHeader.buffer).setUint32(0, 2048 + 8, false);
    moovHeader.set(ascii4('moov'), 4);

    const fileSize = ftyp.length + Number(mdatTotal) + 2056;
    const moovOffset = ftyp.length + Number(mdatTotal);
    let bytesRead = 0;
    const readRange: RangeReader = (offset, length) => {
      bytesRead += length;
      if (offset === 0) return ftyp.subarray(0, Math.min(length, ftyp.length));
      if (offset === ftyp.length) return mdatHeader.subarray(0, length);
      if (offset === moovOffset) return moovHeader.subarray(0, length);
      return new Uint8Array(0);
    };

    const res = await hasTopLevelIsoBmffBox(fileSize, readRange, 'moov');
    expect(res).toEqual({ found: true, boxesInspected: 3, reason: 'found' });
    expect(bytesRead).toBeLessThan(64);
  });

  it('5. rejects truncated MP4 missing moov completely', async () => {
    const file = concat(makeFtyp(), makeBox('mdat', 65536));
    const res = await hasTopLevelIsoBmffBox(file.length, readerForBuffer(file).readRange, 'moov');
    expect(res).toEqual({ found: false, boxesInspected: 2, reason: 'not_found' });
  });

  it('6. rejects truncated MP4 whose mdat payload embeds fake "\\x00\\x00\\x01\\x00moov"', async () => {
    const mdat = makeBox('mdat', 65536, 0x55);
    mdat.set([0x00, 0x00, 0x01, 0x00, 0x6d, 0x6f, 0x6f, 0x76], mdat.length - 200);
    const file = concat(makeFtyp(), mdat);
    const res = await hasTopLevelIsoBmffBox(file.length, readerForBuffer(file).readRange, 'moov');
    expect(res).toEqual({ found: false, boxesInspected: 2, reason: 'not_found' });
  });

  it('7. rejects MP4 truncated mid-moov or with zero-payload moov', async () => {
    const fullMoov = makeBox('moov', 512 * 1024);
    const cutFile = concat(makeFtyp(), makeBox('mdat', 65536), fullMoov.subarray(0, 200_000));
    expect(await hasTopLevelIsoBmffBox(cutFile.length, readerForBuffer(cutFile).readRange, 'moov')).toEqual({
      found: false,
      boxesInspected: 2,
      reason: 'truncated_box',
    });

    const emptyMoov = concat(makeFtyp(), makeBox('moov', 0));
    expect(await hasTopLevelIsoBmffBox(emptyMoov.length, readerForBuffer(emptyMoov).readRange, 'moov')).toEqual({
      found: false,
      boxesInspected: 2,
      reason: 'truncated_box',
    });
  });

  it('8. rejects malformed box sizes, bad 4CCs, maxBoxes overflow, and abort signal', async () => {
    const badSmall = concat(makeFtyp(), new Uint8Array([0, 0, 0, 4, 0x6d, 0x6f, 0x6f, 0x76, 0, 0]));
    expect((await hasTopLevelIsoBmffBox(badSmall.length, readerForBuffer(badSmall).readRange, 'moov')).reason).toBe('invalid_size');

    const badLarge = new Uint8Array(16);
    new DataView(badLarge.buffer).setUint32(0, 1, false);
    badLarge.set(ascii4('moov'), 4);
    new DataView(badLarge.buffer).setBigUint64(8, 12n, false);
    const badLargeFile = concat(makeFtyp(), badLarge);
    expect((await hasTopLevelIsoBmffBox(badLargeFile.length, readerForBuffer(badLargeFile).readRange, 'moov')).reason).toBe('invalid_size');

    const shortLargeFile = concat(makeFtyp(), new Uint8Array([0, 0, 0, 1, 0x6d, 0x6f, 0x6f, 0x76, 0, 0]));
    expect((await hasTopLevelIsoBmffBox(shortLargeFile.length, readerForBuffer(shortLargeFile).readRange, 'moov')).reason).toBe('truncated_box');

    const badType = concat(makeFtyp(), new Uint8Array([0, 0, 0, 16, 0x00, 0x01, 0x02, 0x03, 0, 0, 0, 0, 0, 0, 0, 0]));
    expect((await hasTopLevelIsoBmffBox(badType.length, readerForBuffer(badType).readRange, 'moov')).reason).toBe('invalid_type');

    const manyFree = new Uint8Array(MAX_ISO_BMFF_BOXES * 8 + 16);
    for (let i = 0; i < MAX_ISO_BMFF_BOXES; i += 1) {
      new DataView(manyFree.buffer).setUint32(i * 8, 8, false);
      manyFree.set(ascii4('free'), i * 8 + 4);
    }
    const capped = await hasTopLevelIsoBmffBox(manyFree.length, readerForBuffer(manyFree).readRange, 'moov');
    expect(capped).toEqual({ found: false, boxesInspected: MAX_ISO_BMFF_BOXES, reason: 'max_boxes_exceeded' });

    const aborted = await hasTopLevelIsoBmffBox(manyFree.length, readerForBuffer(manyFree).readRange, 'moov', {
      signal: { aborted: true },
    });
    expect(aborted).toEqual({ found: false, boxesInspected: 0, reason: 'aborted' });
  });
});

describe('P0-B FIXTURE — DEF-37 MPEG-TS sync validation', () => {
  const makeTs = (packets: number): Uint8Array => {
    const out = new Uint8Array(TS_PACKET * packets).fill(0xbb);
    for (let i = 0; i < packets; i += 1) out[i * TS_PACKET] = 0x47;
    return out;
  };

  it('accepts sync-aligned MPEG-TS packets (0x47 every 188 bytes)', () => {
    const valid = makeTs(8);
    expect(validateTsTransfer(valid, valid.length)).toBe(true);
    expect(validateTsTransfer(valid, TS_PACKET * 500)).toBe(true);
    expect(validateTsTransfer(makeTs(4), 0)).toBe(true);
  });

  it('rejects corrupt garbage whose length happens to be an exact 188-byte multiple', () => {
    const garbage = new Uint8Array(TS_PACKET * 8).fill(0xaa);
    expect(validateTsTransfer(garbage, garbage.length)).toBe(false);
  });

  it('rejects truncated mid-packet TS and corrupted sync byte inside trailing window', () => {
    const valid = makeTs(8);
    expect(validateTsTransfer(valid, valid.length + 10)).toBe(false);
    expect(validateTsTransfer(valid.subarray(0, valid.length - 10), 0)).toBe(false);
    const flipped = valid.slice();
    flipped[flipped.length - TS_PACKET * 3] = 0x00;
    expect(validateTsTransfer(flipped, flipped.length)).toBe(false);
  });

  it('accepts standard 188-byte MPEG-TS null/padding packets (PID 0x1FFF)', () => {
    const packets = makeTs(6);
    // Replace final two packets with ISO/IEC 13818-1 null padding packets (PID 0x1FFF).
    for (const idx of [4, 5]) {
      const start = idx * TS_PACKET;
      packets.fill(0xff, start, start + TS_PACKET);
      packets[start] = 0x47;
      packets[start + 1] = 0x1f;
      packets[start + 2] = 0xff;
      packets[start + 3] = 0x10;
    }
    expect(validateTsTransfer(packets, packets.length)).toBe(true);
    expect(validateTsTransfer(packets, TS_PACKET * 500)).toBe(true);
  });

  it('rejects unsupported 192-byte M2TS and 204-byte DVB-RS strides', () => {
    const makeStride = (stride: number, syncOffset: number, count: number) => {
      const out = new Uint8Array(stride * count).fill(0x55);
      for (let i = 0; i < count; i += 1) out[i * stride + syncOffset] = 0x47;
      return out;
    };
    const m2ts = makeStride(192, 4, 8);
    expect(validateTsTransfer(m2ts, m2ts.length)).toBe(false);
    const dvbRs = makeStride(204, 0, 8);
    expect(validateTsTransfer(dvbRs, dvbRs.length)).toBe(false);
  });

  it('rejects empty or non-empty garbage with unknown totalSize === 0', () => {
    expect(validateTsTransfer(new Uint8Array(0), 0)).toBe(false);
    expect(validateTsTransfer(new Uint8Array(TS_PACKET * 4).fill(0xaa), 0)).toBe(false);
  });
});
