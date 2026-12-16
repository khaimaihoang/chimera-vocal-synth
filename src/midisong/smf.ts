/**
 * A Standard MIDI File reader (format 0 and 1): the notes of each track, the tempo map and the
 * lyric and text events, with every time in ticks and in seconds. Enough for a sung melody; it
 * keeps no controllers, program changes or sysex.
 */

export interface SmfNote {
  /** start and length in ticks */
  tick: number;
  ticks: number;
  /** start and length in seconds (through the tempo map) */
  t: number;
  dur: number;
  midi: number;
  velocity: number;
  channel: number;
}

export interface SmfText {
  tick: number;
  t: number;
  /** 0x05 lyric, 0x01 text (karaoke .kar files keep their syllables here) */
  kind: number;
  text: string;
}

/** A channel message other than a note: program change, controller or pitch bend. */
export interface SmfEvent {
  tick: number;
  t: number;
  channel: number;
  kind: "program" | "cc" | "bend";
  /** program number, controller number, or the bend (-8192..8191) */
  a: number;
  /** controller value */
  b: number;
}

export interface SmfTrack {
  name: string;
  notes: SmfNote[];
  texts: SmfText[];
  events: SmfEvent[];
}

export interface Smf {
  format: number;
  /** ticks per quarter note */
  ppq: number;
  /** [tick, microseconds per quarter], sorted by tick; starts at tick 0 */
  tempos: [number, number][];
  tracks: SmfTrack[];
}

class Reader {
  pos = 0;
  constructor(readonly b: Uint8Array) {}
  get done(): boolean {
    return this.pos >= this.b.length;
  }
  u8(): number {
    if (this.pos >= this.b.length) throw new Error("MIDI file ends early");
    return this.b[this.pos++];
  }
  u16(): number {
    return (this.u8() << 8) | this.u8();
  }
  u32(): number {
    return ((this.u8() << 24) >>> 0) + (this.u8() << 16) + (this.u8() << 8) + this.u8();
  }
  vlq(): number {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const c = this.u8();
      v = (v << 7) | (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    throw new Error("bad variable-length number in MIDI file");
  }
  str(n: number): string {
    return String.fromCharCode(...this.bytes(n));
  }
  bytes(n: number): Uint8Array {
    if (this.pos + n > this.b.length) throw new Error("MIDI file ends early");
    const out = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

/** Text in a MIDI file: UTF-8 when it decodes as such, else Latin-1 (older files). */
function decodeText(b: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return String.fromCharCode(...b);
  }
}

interface RawTrack {
  name: string;
  notes: { tick: number; ticks: number; midi: number; velocity: number; channel: number }[];
  texts: { tick: number; kind: number; text: string }[];
  events: { tick: number; channel: number; kind: "program" | "cc" | "bend"; a: number; b: number }[];
  tempos: [number, number][];
}

function readTrack(r: Reader, end: number): RawTrack {
  const out: RawTrack = { name: "", notes: [], texts: [], events: [], tempos: [] };
  /** sounding notes by channel*128+pitch: their start tick and velocity (a stack: repeated note-ons) */
  const open = new Map<number, { tick: number; velocity: number }[]>();
  let tick = 0;
  let status = 0;
  const off = (key: number, at: number) => {
    const s = open.get(key);
    const on = s?.shift();
    if (!on) return;
    if (at > on.tick) out.notes.push({ tick: on.tick, ticks: at - on.tick, midi: key & 127, velocity: on.velocity, channel: key >> 7 });
  };
  while (r.pos < end) {
    tick += r.vlq();
    let b = r.u8();
    if (b === 0xff) {
      const type = r.u8();
      const len = r.vlq();
      const data = r.bytes(len);
      if (type === 0x2f) break;
      if (type === 0x51 && len === 3) out.tempos.push([tick, (data[0] << 16) | (data[1] << 8) | data[2]]);
      else if (type === 0x03 && !out.name) out.name = decodeText(data).trim();
      else if (type === 0x05 || type === 0x01) out.texts.push({ tick, kind: type, text: decodeText(data) });
      continue;
    }
    if (b === 0xf0 || b === 0xf7) {
      r.bytes(r.vlq());
      continue;
    }
    if (b & 0x80) status = b;
    else {
      if (!status) throw new Error("MIDI running status with no status byte");
      r.pos--; // running status: this byte is data
      b = status;
    }
    const kind = status & 0xf0;
    const ch = status & 0x0f;
    const d1 = r.u8();
    const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : r.u8();
    const key = ch * 128 + (d1 & 127);
    if (kind === 0x90 && d2 > 0) {
      let s = open.get(key);
      if (!s) open.set(key, (s = []));
      s.push({ tick, velocity: d2 });
    } else if (kind === 0x80 || kind === 0x90) off(key, tick);
    else if (kind === 0xc0) out.events.push({ tick, channel: ch, kind: "program", a: d1 & 127, b: 0 });
    else if (kind === 0xe0) out.events.push({ tick, channel: ch, kind: "bend", a: ((d2 & 127) << 7 | (d1 & 127)) - 8192, b: 0 });
    else if (kind === 0xb0) out.events.push({ tick, channel: ch, kind: "cc", a: d1 & 127, b: d2 & 127 });
    if (kind === 0xb0 && (d1 === 123 || d1 === 120)) for (const k of [...open.keys()]) if (k >> 7 === ch) while (open.get(k)?.length) off(k, tick);
  }
  // notes still held at the track's end close there
  for (const [k, s] of open) while (s.length) off(k, tick);
  r.pos = end;
  out.notes.sort((a, b) => a.tick - b.tick || b.midi - a.midi);
  return out;
}

/** ticks → seconds through a tempo map */
export function tickClock(ppq: number, tempos: [number, number][]): (tick: number) => number {
  const marks: { tick: number; t: number; us: number }[] = [];
  let t = 0;
  for (let i = 0; i < tempos.length; i++) {
    const [tk, us] = tempos[i];
    if (i > 0) t += ((tk - tempos[i - 1][0]) * tempos[i - 1][1]) / ppq / 1e6;
    marks.push({ tick: tk, t, us });
  }
  return (tick) => {
    let m = marks[0];
    for (const x of marks) {
      if (x.tick > tick) break;
      m = x;
    }
    return m.t + ((tick - m.tick) * m.us) / ppq / 1e6;
  };
}

export function parseSmf(bytes: Uint8Array): Smf {
  const r = new Reader(bytes);
  // RIFF-wrapped MIDI (.rmi): skip to the MThd chunk
  if (r.str(4) === "RIFF") {
    const at = findChunk(bytes, "MThd");
    if (at < 0) throw new Error("no MIDI data in this RIFF file");
    r.pos = at;
  } else r.pos = 0;
  if (r.str(4) !== "MThd") throw new Error("not a MIDI file (no MThd header)");
  const hlen = r.u32();
  const format = r.u16();
  const ntracks = r.u16();
  const division = r.u16();
  r.pos += hlen - 6;
  if (division & 0x8000) throw new Error("SMPTE-timed MIDI files are not supported");
  const ppq = division || 480;
  const raws: RawTrack[] = [];
  while (!r.done && raws.length < ntracks) {
    if (r.pos + 8 > bytes.length) break;
    const id = r.str(4);
    const len = r.u32();
    const end = Math.min(bytes.length, r.pos + len);
    if (id !== "MTrk") {
      r.pos = end;
      continue;
    }
    raws.push(readTrack(r, end));
  }
  if (!raws.length) throw new Error("no tracks in this MIDI file");
  let tempos = raws.flatMap((t) => t.tempos).sort((a, b) => a[0] - b[0]);
  if (!tempos.length || tempos[0][0] > 0) tempos = [[0, 500000], ...tempos];
  // one tempo per tick (the last written wins)
  tempos = tempos.filter((x, i) => i === tempos.length - 1 || tempos[i + 1][0] !== x[0]);
  const sec = tickClock(ppq, tempos);
  const tracks: SmfTrack[] = raws.map((t, i) => ({
    name: t.name || `Track ${i + 1}`,
    notes: t.notes.map((n) => ({ ...n, t: sec(n.tick), dur: sec(n.tick + n.ticks) - sec(n.tick) })),
    texts: t.texts.map((x) => ({ ...x, t: sec(x.tick) })),
    events: t.events.map((x) => ({ ...x, t: sec(x.tick) })),
  }));
  return { format, ppq, tempos, tracks };
}

function findChunk(b: Uint8Array, id: string): number {
  for (let i = 0; i + 4 <= b.length; i++) if (String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]) === id) return i;
  return -1;
}

// ------------------------------------------------------------------ writing (tests, the demo file)

function vlqBytes(v: number): number[] {
  const out = [v & 0x7f];
  while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
  return out;
}

/**
 * A format-0 file of one melody: `[midi, beats]` pairs (midi <= 0 is a rest) at `bpm`, with one
 * lyric event per sounding note when `lyrics` is given.
 */
export function writeSmf(notes: [number, number][], bpm: number, lyrics?: string[], ppq = 480): Uint8Array {
  const ev: number[] = [];
  const us = Math.round(60e6 / bpm);
  ev.push(0, 0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255);
  const name = new TextEncoder().encode("Melody");
  ev.push(0, 0xff, 0x03, name.length, ...name);
  let wait = 0;
  let k = 0;
  for (const [midi, beats] of notes) {
    const len = Math.round(beats * ppq);
    if (midi <= 0) {
      wait += len;
      continue;
    }
    if (lyrics && lyrics[k] !== undefined) {
      const t = new TextEncoder().encode(lyrics[k]);
      ev.push(...vlqBytes(wait), 0xff, 0x05, ...vlqBytes(t.length), ...t);
      wait = 0;
    }
    k++;
    ev.push(...vlqBytes(wait), 0x90, midi, 96);
    ev.push(...vlqBytes(len), 0x80, midi, 0);
    wait = 0;
  }
  ev.push(...vlqBytes(wait), 0xff, 0x2f, 0);
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (ppq >> 8) & 255, ppq & 255];
  const n = ev.length;
  return new Uint8Array([...head, 0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...ev]);
}
