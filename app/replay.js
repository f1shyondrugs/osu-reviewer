// osu! replay (.osr) reader incl. a small LZMA ("LZMA alone") decoder.
// Works in Node (tests, main process) and in the browser (analysis page).
// Format reference: https://osu.ppy.sh/wiki/en/Client/File_formats/osr_(file_format)
(function (exports) {
  'use strict';

  // ------------------------------------------------------------------ LZMA
  // Straight port of the reference decoder (LzmaSpec.cpp from the LZMA SDK, public domain).
  const PROB_INIT = 1024;

  function lzmaDecompress(src, start, end) {
    let pos = start;
    if (end - start < 13) throw new Error('LZMA: header too short');
    let d = src[pos++];
    if (d >= 9 * 5 * 5) throw new Error('LZMA: bad properties');
    const lc = d % 9;
    d = (d / 9) | 0;
    const lp = d % 5;
    const pb = (d / 5) | 0;
    pos += 4; // dictionary size: the whole output stays in memory anyway
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < 4; i++) lo += src[pos + i] * 2 ** (8 * i);
    for (let i = 0; i < 4; i++) hi += src[pos + 4 + i] * 2 ** (8 * i);
    pos += 8;
    const sizeKnown = !(lo === 0xffffffff && hi === 0xffffffff);
    const unpackSize = sizeKnown ? hi * 4294967296 + lo : -1;
    if (sizeKnown && unpackSize > 512 * 1024 * 1024) throw new Error('LZMA: output too large');

    let out = new Uint8Array(sizeKnown ? unpackSize : Math.max(1024, (end - pos) * 8));
    let outPos = 0;
    const ensure = (n) => {
      if (n <= out.length) return;
      if (sizeKnown) throw new Error('LZMA: data exceeds declared size');
      const b = new Uint8Array(Math.max(n, out.length * 2));
      b.set(out);
      out = b;
    };

    // range decoder
    if (src[pos++] !== 0) throw new Error('LZMA: corrupted stream');
    let range = 0xffffffff;
    let code = 0;
    for (let i = 0; i < 4; i++) code = (code * 256 + src[pos++]) >>> 0;
    if (code === range) throw new Error('LZMA: corrupted stream');
    const next = () => (pos < end ? src[pos++] : 0);
    function bit(p, i) {
      const v = p[i];
      const bound = (range >>> 11) * v;
      let b;
      if (code < bound) {
        p[i] = v + ((2048 - v) >>> 5);
        range = bound;
        b = 0;
      } else {
        p[i] = v - (v >>> 5);
        code -= bound;
        range -= bound;
        b = 1;
      }
      if (range < 16777216) {
        range = (range * 256) >>> 0;
        code = (code * 256 + next()) >>> 0;
      }
      return b;
    }
    function direct(n) {
      let res = 0;
      for (; n > 0; n--) {
        range = range >>> 1;
        let b = 0;
        if (code >= range) {
          code -= range;
          b = 1;
        }
        res = res * 2 + b;
        if (range < 16777216) {
          range = (range * 256) >>> 0;
          code = (code * 256 + next()) >>> 0;
        }
      }
      return res;
    }
    function tree(p, base, n) {
      let m = 1;
      for (let i = 0; i < n; i++) m = (m << 1) + bit(p, base + m);
      return m - (1 << n);
    }
    function treeRev(p, base, n) {
      let m = 1;
      let sym = 0;
      for (let i = 0; i < n; i++) {
        const b = bit(p, base + m);
        m = (m << 1) + b;
        sym |= b << i;
      }
      return sym;
    }
    const probs = (n) => new Uint16Array(n).fill(PROB_INIT);
    function lenCoder() {
      return { choice: probs(2), low: probs(16 << 3), mid: probs(16 << 3), high: probs(256) };
    }
    function lenDecode(c, posState) {
      if (bit(c.choice, 0) === 0) return tree(c.low, posState << 3, 3);
      if (bit(c.choice, 1) === 0) return 8 + tree(c.mid, posState << 3, 3);
      return 16 + tree(c.high, 0, 8);
    }

    const lit = probs(0x300 << (lc + lp));
    const posSlot = probs(4 << 6);
    const posDec = probs(115);
    const align = probs(16);
    const isMatch = probs(12 << 4);
    const isRep = probs(12);
    const isRepG0 = probs(12);
    const isRepG1 = probs(12);
    const isRepG2 = probs(12);
    const isRep0Long = probs(12 << 4);
    const lenDec = lenCoder();
    const repLenDec = lenCoder();
    const pbMask = (1 << pb) - 1;
    const lpMask = (1 << lp) - 1;

    let state = 0;
    let rep0 = 0;
    let rep1 = 0;
    let rep2 = 0;
    let rep3 = 0;
    for (;;) {
      if (sizeKnown && outPos >= unpackSize) break;
      if (pos > end + 4) throw new Error('LZMA: unexpected end of data');
      const posState = outPos & pbMask;
      if (bit(isMatch, (state << 4) + posState) === 0) {
        const prev = outPos > 0 ? out[outPos - 1] : 0;
        const base = 0x300 * (((outPos & lpMask) << lc) + (prev >>> (8 - lc)));
        let sym = 1;
        if (state >= 7) {
          let matchByte = out[outPos - rep0 - 1];
          do {
            const mb = (matchByte >>> 7) & 1;
            matchByte <<= 1;
            const b = bit(lit, base + ((1 + mb) << 8) + sym);
            sym = (sym << 1) | b;
            if (mb !== b) break;
          } while (sym < 0x100);
        }
        while (sym < 0x100) sym = (sym << 1) | bit(lit, base + sym);
        ensure(outPos + 1);
        out[outPos++] = sym - 0x100;
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }
      let len;
      if (bit(isRep, state) !== 0) {
        if (outPos === 0) throw new Error('LZMA: corrupted stream');
        if (bit(isRepG0, state) === 0) {
          if (bit(isRep0Long, (state << 4) + posState) === 0) {
            state = state < 7 ? 9 : 11;
            ensure(outPos + 1);
            out[outPos] = out[outPos - rep0 - 1];
            outPos++;
            continue;
          }
        } else {
          let dist;
          if (bit(isRepG1, state) === 0) {
            dist = rep1;
          } else {
            if (bit(isRepG2, state) === 0) {
              dist = rep2;
            } else {
              dist = rep3;
              rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = dist;
        }
        len = lenDecode(repLenDec, posState);
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        len = lenDecode(lenDec, posState);
        state = state < 7 ? 7 : 10;
        // distance
        const lenState = len < 3 ? len : 3;
        const slot = tree(posSlot, lenState << 6, 6);
        let dist;
        if (slot < 4) {
          dist = slot;
        } else {
          const nb = (slot >>> 1) - 1;
          dist = (2 | (slot & 1)) * 2 ** nb;
          if (slot < 14) dist += treeRev(posDec, dist - slot, nb);
          else dist += direct(nb - 4) * 16 + treeRev(align, 0, 4);
        }
        if (dist === 0xffffffff) break; // end marker
        rep0 = dist;
        if (rep0 >= outPos) throw new Error('LZMA: distance out of range');
      }
      len += 2;
      if (sizeKnown && outPos + len > unpackSize) len = unpackSize - outPos;
      ensure(outPos + len);
      for (let i = 0; i < len; i++, outPos++) out[outPos] = out[outPos - rep0 - 1];
    }
    return out.subarray(0, outPos);
  }

  // ------------------------------------------------------------------- OSR
  const MODS = {
    NF: 1, EZ: 2, TD: 4, HD: 8, HR: 16, SD: 32, DT: 64, RX: 128, HT: 256, NC: 512, FL: 1024, AT: 2048, SO: 4096, AP: 8192,
    PF: 16384, CN: 4194304, SV2: 536870912, MR: 1073741824,
  };

  function utf8(bytes) {
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    return Buffer.from(bytes).toString('utf8');
  }

  function Reader(b) {
    this.b = b;
    this.p = 0;
  }
  Reader.prototype.need = function (n) {
    if (this.p + n > this.b.length) throw new Error('OSR: unexpected end of file');
  };
  Reader.prototype.u8 = function () {
    this.need(1);
    return this.b[this.p++];
  };
  Reader.prototype.i16 = function () {
    this.need(2);
    const v = this.b[this.p] | (this.b[this.p + 1] << 8);
    this.p += 2;
    return v & 0x8000 ? v - 0x10000 : v;
  };
  Reader.prototype.i32 = function () {
    this.need(4);
    const b = this.b;
    const p = this.p;
    this.p += 4;
    return b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24);
  };
  Reader.prototype.i64 = function () {
    const lo = this.i32() >>> 0;
    const hi = this.i32();
    return hi * 4294967296 + lo;
  };
  Reader.prototype.uleb = function () {
    let r = 0;
    let s = 0;
    for (;;) {
      const v = this.u8();
      r += (v & 0x7f) * 2 ** s;
      if (!(v & 0x80)) return r;
      s += 7;
      if (s > 35) throw new Error('OSR: bad string length');
    }
  };
  Reader.prototype.str = function () {
    const k = this.u8();
    if (k === 0) return '';
    if (k !== 0x0b) throw new Error('OSR: bad string marker');
    const n = this.uleb();
    this.need(n);
    const s = utf8(this.b.subarray(this.p, this.p + n));
    this.p += n;
    return s;
  };

  // .NET ticks (100 ns since 0001-01-01) -> JS ms
  const TICKS_EPOCH = 621355968000000000;
  function ticksToMs(t) {
    return (t - TICKS_EPOCH) / 10000;
  }

  // Returns header info only (cheap: no decompression). Throws on invalid files.
  function readHeader(bytes) {
    const r = new Reader(bytes);
    const h = {};
    h.mode = r.u8();
    h.version = r.i32();
    h.beatmapMd5 = r.str();
    h.player = r.str();
    h.replayMd5 = r.str();
    h.n300 = r.i16();
    h.n100 = r.i16();
    h.n50 = r.i16();
    h.nGeki = r.i16();
    h.nKatu = r.i16();
    h.nMiss = r.i16();
    h.score = r.i32();
    h.maxCombo = r.i16();
    h.perfect = r.u8() === 1;
    h.mods = r.i32() >>> 0;
    h.lifeBar = r.str();
    h.timestamp = ticksToMs(r.i64());
    h.dataLength = r.i32();
    h.dataStart = r.p;
    return h;
  }

  // lazer's extra score info (statistics, rank, mods) behind the frames; null for stable replays.
  // Cheap: skips the cursor data, so the library can read it for every replay.
  function readScoreInfo(bytes, header) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    try {
      const h = header || readHeader(bytes);
      const r = new Reader(bytes);
      r.p = h.dataStart + h.dataLength;
      if (h.dataLength < 0 || r.p + 12 > bytes.length) return null;
      r.i64(); // online score id
      const n = r.i32();
      return n > 13 && r.p + n <= bytes.length ? JSON.parse(utf8(lzmaDecompress(bytes, r.p, r.p + n))) : null;
    } catch (e) {
      return null; // optional block; older files do not have it
    }
  }

  function looksLikeOsr(bytes) {
    if (!bytes || bytes.length < 40) return false;
    const v = bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24);
    return bytes[0] <= 3 && v > 20000000 && v < 40000000 && bytes[5] === 0x0b;
  }

  function modList(bits) {
    const out = [];
    for (const k of Object.keys(MODS)) if (bits & MODS[k]) out.push(k);
    if (out.includes('NC')) out.splice(out.indexOf('DT'), 1);
    if (out.includes('PF')) out.splice(out.indexOf('SD'), 1);
    return out;
  }

  // Full parse: header, cursor/key frames and (lazer) the extra score info JSON.
  function parseOsr(bytes) {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const h = readHeader(bytes);
    if (h.dataLength < 0 || h.dataStart + h.dataLength > bytes.length) throw new Error('OSR: bad replay data length');
    const text = utf8(lzmaDecompress(bytes, h.dataStart, h.dataStart + h.dataLength));
    const r = new Reader(bytes);
    r.p = h.dataStart + h.dataLength;
    h.scoreId = r.p + 8 <= bytes.length ? r.i64() : 0;
    h.lazer = readScoreInfo(bytes, h);

    // frames "w|x|y|z,": w = delta ms, z = buttons (1 = left, 2 = right, 4/8 = keys (stable), 16 = smoke)
    const parts = text.split(',');
    const t = new Float64Array(parts.length);
    const x = new Float32Array(parts.length);
    const y = new Float32Array(parts.length);
    const k = new Uint8Array(parts.length);
    let n = 0;
    let time = 0;
    let seed = 0;
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i];
      if (!s) continue;
      const f = s.split('|');
      if (f.length < 4) continue;
      const w = parseFloat(f[0]);
      if (w === -12345) {
        seed = parseInt(f[3], 10) || 0;
        continue;
      }
      if (!isFinite(w)) continue;
      time += w;
      // stable writes two dummy frames at the start (y = -500)
      const fy = parseFloat(f[2]);
      if (n < 3 && fy === -500) continue;
      t[n] = time;
      x[n] = parseFloat(f[1]);
      y[n] = fy;
      k[n] = (parseInt(f[3], 10) || 0) & 0xff;
      n++;
    }
    h.frames = { n, t: t.subarray(0, n), x: x.subarray(0, n), y: y.subarray(0, n), k: k.subarray(0, n) };
    h.seed = seed;

    // mods: prefer lazer's full mod list (custom rates, settings)
    h.modNames = modList(h.mods);
    h.modSettings = {};
    if (h.lazer && Array.isArray(h.lazer.mods)) {
      const names = [];
      for (const m of h.lazer.mods) {
        if (!m || typeof m.acronym !== 'string') continue;
        names.push(m.acronym);
        h.modSettings[m.acronym] = m.settings && typeof m.settings === 'object' ? m.settings : {};
      }
      h.modNames = names;
    }
    h.rate = rateFor(h.modNames, h.modSettings);
    return h;
  }

  function rateFor(names, settings) {
    const s = (a) => (settings && settings[a]) || {};
    for (const a of ['DT', 'NC']) if (names.includes(a)) return num(s(a).speed_change, 1.5);
    for (const a of ['HT', 'DC']) if (names.includes(a)) return num(s(a).speed_change, 0.75);
    return 1;
  }
  function num(v, d) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : d;
  }

  exports.lzmaDecompress = lzmaDecompress;
  exports.readHeader = readHeader;
  exports.parseOsr = parseOsr;
  exports.readScoreInfo = readScoreInfo;
  exports.looksLikeOsr = looksLikeOsr;
  exports.modList = modList;
  exports.MODS = MODS;
})(typeof module !== 'undefined' && module.exports ? module.exports : (window.OsuReplay = {}));
