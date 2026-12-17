/**
 * The MIDI song page: open a MIDI file, pick the track the voice sings, give it words, and hear
 * CHIMERA sing it over the file's other tracks (played through a SoundFont). Everything runs in
 * the browser: the voice is rendered offline by the wasm engine, the band is Web Audio.
 */
import { Chimera } from "./chimera.ts";
import { parseSmf, type Smf } from "./smf.ts";
import { assign, holdEnds, lyricsOf, melodyOf, noteName, phrases, suggestOctave, type Assigned, type ExtraNotes, type MelodyNote, type SungPhrase } from "./melody.ts";
import { PRE_ROLL, renderVocal, wav, zip, type VoiceOptions } from "./render.ts";
import { SoundFont, wavSamples } from "./sf2.ts";
import { bandNotes, GM, SoundFontPlayer, type PlayNote } from "./synth.ts";
import { demoMidi } from "./demo.ts";
import { vietnamesePhrase, vietnameseSyllables } from "./vietnamese.ts";
import type { BodyMix, Lang, Syllable } from "../wasm/types.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const BODIES: Record<string, { mix: BodyMix; center: number }> = {
  male: { mix: { female: 0, child: 0 }, center: 52 },
  female: { mix: { female: 1, child: 0 }, center: 64 },
  child: { mix: { female: 0.5, child: 1 }, center: 67 },
};

// ------------------------------------------------------------------ state

let engine: Chimera | null = null;
let smf: Smf | null = null;
let fileName = "";
let vocalTrack = -1;
let played = new Set<number>();
let melody: MelodyNote[] = [];
let skip = new Set<number>();
let syls: Syllable[] = [];
let la: Syllable | null = null;
let assigned: Assigned[] = [];
let song: SungPhrase[] = [];
let vocal: { key: string; audio: Float32Array; rate: number; peak: number } | null = null;
let sf: SoundFont | null = null;
let sfName = "";
let player: SoundFontPlayer | null = null;
let ctx: AudioContext | null = null;
let playing: { zero: number; timer: number; srcs: AudioScheduledSourceNode[]; end: number } | null = null;
let busy = false;
/** bumped by every play and stop, so a render under way knows it was stopped */
let playId = 0;

// ------------------------------------------------------------------ loading

async function fetchFirst(urls: string[]): Promise<Response> {
  let last: unknown = null;
  for (const u of urls) {
    try {
      const r = await fetch(u);
      if (r.ok) return r;
      last = new Error(`${u}: HTTP ${r.status}`);
    } catch (e) {
      last = e;
    }
  }
  throw last ?? new Error("not found");
}

async function gzText(r: Response): Promise<string> {
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return new TextDecoder().decode(bytes);
}

/** Read a response's body with progress (bytes received of Content-Length when given). */
async function readWithProgress(r: Response, onBytes: (got: number, total: number) => void): Promise<ArrayBuffer> {
  const total = Number(r.headers.get("content-length")) || 0;
  if (!r.body) return r.arrayBuffer();
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onBytes(got, total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out.buffer;
}

async function boot(): Promise<void> {
  status("Đang tải engine giọng hát…");
  const r = await fetchFirst(["./chimera.wasm", "/src/wasm/chimera.wasm"]);
  engine = await Chimera.load(await r.arrayBuffer());
  la = engine.syllables("la", "en")[0] ?? null;
  status("Engine sẵn sàng. Mở một file MIDI hoặc thử bài mẫu.");
  // the dictionary makes English words right; until it arrives, letter-to-sound rules read them
  fetchFirst(["./cmudict.txt", "/data/cmudict.txt.gz"])
    .then(gzText)
    .then((t) => {
      engine!.loadDictionary(t);
      relyric();
    })
    .catch(() => note("Không tải được từ điển tiếng Anh: lời tiếng Anh được đọc theo quy tắc chữ."));
}

async function ensureSoundFont(): Promise<boolean> {
  if (sf) return true;
  if (![...played].some((i) => smf?.tracks[i]?.notes.length)) return true;
  try {
    const onBytes = (got: number, total: number) =>
      progress(total ? got / total : 0, `Đang tải soundfont nhạc cụ… ${(got / 1048576).toFixed(1)}${total ? ` / ${(total / 1048576).toFixed(1)}` : ""} MB`);
    let font: SoundFont;
    try {
      // the built page: the SoundFont split into its samples (WAV) and its preset tables (JSON)
      const t = (await (await fetchFirst(["./GeneralUser-GS-presets.json"])).json()) as { tables: string };
      const tables = Uint8Array.from(atob(t.tables), (c) => c.charCodeAt(0));
      const samples = wavSamples(await readWithProgress(await fetchFirst(["./GeneralUser-GS-samples.wav"]), onBytes));
      font = new SoundFont(tables.buffer, samples);
    } catch {
      font = new SoundFont(await readWithProgress(await fetchFirst(["./GeneralUser-GS.sf2", "/soundfonts/GeneralUser-GS.sf2"]), onBytes));
    }
    setSoundFont(font, "GeneralUser GS");
    return true;
  } catch (e) {
    note(`Không tải được soundfont nhạc cụ (${(e as Error).message}). Chọn một file .sf2 của bạn ở mục Nhạc nền, hoặc tắt các track nhạc cụ.`);
    return false;
  }
}

function setSoundFont(s: SoundFont, name: string): void {
  sf = s;
  sfName = name;
  player = new SoundFontPlayer(s);
  $("sfname").textContent = name;
  renderTracks();
}

// ------------------------------------------------------------------ the file

function openMidi(bytes: Uint8Array, name: string): void {
  try {
    smf = parseSmf(bytes);
  } catch (e) {
    note(`Không đọc được file MIDI: ${(e as Error).message}`);
    return;
  }
  stop();
  fileName = name.replace(/\.(mid|midi|kar|rmi)$/i, "");
  // the voice takes the track with lyrics, else the busiest single-line track that isn't drums
  const scored = smf.tracks.map((t, i) => {
    const drums = t.notes.length > 0 && t.notes.every((n) => n.channel === 9);
    const lyr = lyricsOf(t).length > 0;
    const mel = melodyOf(t).length;
    const chordy = t.notes.length / Math.max(1, mel);
    return { i, score: drums || !t.notes.length ? -1 : (lyr ? 1e6 : 0) + mel / chordy };
  });
  const best = scored.sort((a, b) => b.score - a.score)[0];
  vocalTrack = best && best.score >= 0 ? best.i : -1;
  played = new Set(smf.tracks.map((_, i) => i).filter((i) => i !== vocalTrack && smf!.tracks[i].notes.length));
  $("songname").textContent = fileName;
  $("song").hidden = false;
  pickVocal(vocalTrack, true);
}

function pickVocal(i: number, fresh = false): void {
  if (!smf) return;
  const before = vocalTrack;
  vocalTrack = i;
  if (before >= 0 && before !== i && smf.tracks[before].notes.length && !fresh) played.add(before);
  played.delete(i);
  melody = i >= 0 ? melodyOf(smf.tracks[i]) : [];
  skip = new Set();
  const words = i >= 0 ? lyricsOf(smf.tracks[i]) || smf.tracks.map(lyricsOf).find((x) => x) || "" : "";
  if (fresh || words) ($("lyrics") as HTMLTextAreaElement).value = words;
  if (VIETNAMESE.test(words)) ($("lang") as HTMLSelectElement).value = "vi";
  $("midilyrics").hidden = !words;
  const body = BODIES[($("body") as HTMLSelectElement).value];
  ($("octave") as HTMLInputElement).value = String(suggestOctave(melody, body.center));
  showOctave();
  renderTracks();
  relyric();
}

function renderTracks(): void {
  if (!smf) return;
  const rows = smf.tracks
    .map((t, i) => {
      if (!t.notes.length) return "";
      const drums = t.notes.every((n) => n.channel === 9);
      const prog = t.events.find((e) => e.kind === "program");
      const inst = drums ? "Trống" : (sf?.presetName(0, prog?.a ?? 0) || GM[prog?.a ?? 0]);
      const lyr = lyricsOf(t) ? " · có lời" : "";
      return `<tr class="${i === vocalTrack ? "on" : ""}">
        <td><input type="radio" name="voice" value="${i}" ${i === vocalTrack ? "checked" : ""} ${drums ? "disabled" : ""} aria-label="Hát track ${i + 1}"></td>
        <td><input type="checkbox" data-play="${i}" ${played.has(i) ? "checked" : ""} ${i === vocalTrack ? "disabled" : ""} aria-label="Phát track ${i + 1}"></td>
        <td><b>${esc(t.name)}</b><small>${esc(inst)} · ${t.notes.length} nốt${lyr}</small></td></tr>`;
    })
    .join("");
  $("tracks").innerHTML = rows;
}

// ------------------------------------------------------------------ words onto notes

function lang(): Lang | "vi" {
  return ($("lang") as HTMLSelectElement).value as Lang | "vi";
}

/** Vietnamese letters no other language here writes: lyrics with them are sung as Vietnamese. */
const VIETNAMESE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;

function relyric(): void {
  if (!engine) return;
  const text = ($("lyrics") as HTMLTextAreaElement).value;
  try {
    // Vietnamese typed while English is chosen: sing it as Vietnamese
    if (lang() === "en" && VIETNAMESE.test(text)) ($("lang") as HTMLSelectElement).value = "vi";
    const l = lang();
    $("tones-row").hidden = l !== "vi";
    if (l === "vi") {
      const r = vietnameseSyllables(text, num("tones") / 100);
      syls = r.syllables;
      if (r.skipped.length) note(`Không đọc được ${r.skipped.length} từ như tiếng Việt, bỏ qua: ${r.skipped.slice(0, 8).join(", ")}`);
    } else syls = text.trim() ? engine.syllables(text, l) : [];
  } catch (e) {
    syls = [];
    note(`Không tách được âm tiết: ${(e as Error).message}`);
  }
  remap();
}

function remap(): void {
  const extra = ($("extra") as HTMLSelectElement).value as ExtraNotes;
  const r = assign(melody, syls, skip, extra, la);
  assigned = r.notes;
  song = phrases(melody, assigned, shiftVocal(), speed());
  if (lang() === "vi") song = song.map(vietnamesePhrase);
  song = holdEnds(song, melody, speed(), sustain());
  vocal = null;
  const sung = assigned.filter((a) => a.syl).length;
  const lyricNotes = assigned.filter((a) => a.from >= 0).length;
  $("counts").textContent = melody.length
    ? `${melody.length} nốt · ${syls.length} âm tiết · ${song.length} câu` +
      (r.unsung ? ` · ${r.unsung} âm tiết thừa (không có nốt)` : "") +
      (syls.length && lyricNotes < sung ? ` · ${sung - lyricNotes} nốt hát bằng phần thêm` : "") +
      (skip.size ? ` · ${skip.size} nốt bỏ qua` : "")
    : "Track này không có nốt.";
  const bySyl = new Map(assigned.map((a) => [a.note, a]));
  $("map").innerHTML = melody
    .map((m, i) => {
      const a = bySyl.get(i);
      const cls = skip.has(i) ? "skip" : !a?.syl ? "mute" : a.from < 0 ? "fill" : "";
      const text = skip.has(i) ? "×" : a?.syl ? a.syl.text : "·";
      return `<button type="button" class="${cls}" data-n="${i}" title="Nốt ${i + 1}, ${noteName(m.midi)}, ${m.t.toFixed(2)} s"><b>${esc(text)}</b><small>${noteName(m.midi + shiftVocal())}</small></button>`;
    })
    .join("");
  draw();
}

// ------------------------------------------------------------------ settings

const num = (id: string) => Number(($(id) as HTMLInputElement).value);
const speed = () => num("tempo") / 100;
/** How much longer a phrase's last note is held (s): the Ngân box, when ticked. */
const sustain = () => (($("sustain-on") as HTMLInputElement).checked ? Math.max(0, num("sustain") || 0) / 1000 : 0);
const shiftAll = () => num("transpose");
const shiftVocal = () => shiftAll() + 12 * num("octave");

function showOctave(): void {
  const o = num("octave");
  $("octave-v").textContent = o > 0 ? `+${o}` : String(o);
  $("transpose-v").textContent = (shiftAll() > 0 ? "+" : "") + shiftAll();
  $("tempo-v").textContent = `${num("tempo")}%`;
  $("vibrato-v").textContent = `${num("vibrato")}`;
  $("vvol-v").textContent = `${num("vvol")}%`;
  $("mvol-v").textContent = `${num("mvol")}%`;
}

function voiceOptions(): VoiceOptions {
  const robot = ($("robot") as HTMLInputElement).checked;
  return {
    body: BODIES[($("body") as HTMLSelectElement).value].mix,
    vibrato: robot ? 0 : num("vibrato"),
    tension: robot ? 0.75 : 0.55,
    breathiness: robot ? 0 : 0.1,
    drift: robot ? 0 : 0.3,
    pressure: robot ? 10 : 9,
  };
}

/** What the rendered voice depends on (a change means rendering again). */
function vocalKey(): string {
  return JSON.stringify([song, voiceOptions(), ($("body") as HTMLSelectElement).value]);
}

// ------------------------------------------------------------------ rendering and playing

async function renderIfNeeded(): Promise<boolean> {
  if (!engine) return false;
  const key = vocalKey();
  if (vocal && vocal.key === key) return true;
  if (!song.length) {
    vocal = null;
    return true;
  }
  const rate = 48000;
  const t = Date.now();
  const r = await renderVocal(engine, song, voiceOptions(), rate, (f) => progress(f, `Đang hát… ${Math.round(f * 100)}%`));
  vocal = { key, audio: r.audio, rate, peak: r.peak };
  const secs = r.audio.length / rate;
  note(`Giọng hát: ${secs.toFixed(1)} s, render trong ${((Date.now() - t) / 1000).toFixed(1)} s, đỉnh ${r.peak.toFixed(2)}.`);
  return true;
}

function band(): PlayNote[] {
  return smf ? bandNotes(smf, played) : [];
}

function songEnd(notes: PlayNote[]): number {
  const v = vocal ? vocal.audio.length / vocal.rate - PRE_ROLL : 0;
  const b = notes.length ? Math.max(...notes.map((n) => n.end)) / speed() + 1.5 : 0;
  return Math.max(v, b);
}

/** Loudness of the voice: normalized to its peak once known (the engine peaks near 0.75). */
function vocalGain(peak = 0.75): number {
  return (num("vvol") / 100) * (0.8 / Math.max(0.2, peak));
}

async function play(): Promise<void> {
  if (busy) return;
  busy = true;
  setBusy(true);
  stop();
  const id = ++playId;
  try {
    ctx ??= new AudioContext({ latencyHint: "playback" });
    const c = ctx;
    await c.resume();
    if (!engine) return;
    if (!(await ensureSoundFont())) played.clear(), renderTracks();
    if (id !== playId) return;
    const notes = band();
    const master = c.createDynamicsCompressor();
    master.threshold.value = -6;
    master.ratio.value = 8;
    master.connect(c.destination);
    const vg = c.createGain();
    vg.connect(master);
    const mus = c.createGain();
    mus.gain.value = (num("mvol") / 100) * 0.7;
    mus.connect(master);
    const o = { shift: shiftAll(), speed: speed() };
    const bandEnd = notes.length ? Math.max(...notes.map((n) => n.end)) / o.speed + 1.5 : 0;

    // start the band (and the playhead) with the song's beat zero at `zero + PRE_ROLL`
    const begin = (zero: number, vocalSecs: number) => {
      let next = 0;
      const end = Math.max(vocalSecs - PRE_ROLL, bandEnd);
      const tick = () => {
        if (!playing || !player) return;
        const horizon = c.currentTime - (zero + PRE_ROLL) + 1.2;
        while (next < notes.length && notes[next].t / o.speed < horizon) player.play(c, mus, notes[next++], zero + PRE_ROLL, o);
        draw();
        if (c.currentTime > zero + PRE_ROLL + end) stop();
      };
      playing = { zero: zero + PRE_ROLL, timer: window.setInterval(tick, 50), srcs: [], end };
      progress(1, "Đang phát");
      $("play").textContent = "Phát lại từ đầu";
      tick();
    };
    const sing = (audio: Float32Array, from: number, to: number, rate: number, zero: number) => {
      if (!playing || to <= from) return;
      const buf = c.createBuffer(1, to - from, rate);
      buf.copyToChannel(audio.subarray(from, to) as Float32Array<ArrayBuffer>, 0);
      const s = c.createBufferSource();
      s.buffer = buf;
      s.connect(vg);
      const at = zero + from / rate;
      const late = c.currentTime + 0.02 - at;
      if (late > 0) s.start(at + late, late);
      else s.start(at);
      playing.srcs.push(s);
    };

    const key = vocalKey();
    if (!song.length || (vocal && vocal.key === key)) {
      if (!song.length) vocal = null;
      const zero = c.currentTime + 0.25;
      begin(zero, vocal ? vocal.audio.length / vocal.rate : 0);
      if (vocal) {
        vg.gain.value = vocalGain(vocal.peak);
        sing(vocal.audio, 0, vocal.audio.length, vocal.rate, zero);
      }
      return;
    }

    // not rendered yet: sing while rendering, once far enough ahead that it never runs dry
    const rate = 48000;
    vg.gain.value = vocalGain();
    const t0 = performance.now();
    let zero = -1;
    let sent = 0;
    const pending = (audio: Float32Array, to: number, last: boolean) => {
      if (zero < 0) return;
      if (to - sent >= rate || last) {
        sing(audio, sent, to, rate, zero);
        sent = to;
      }
    };
    const r = await renderVocal(
      engine,
      song,
      voiceOptions(),
      rate,
      (f) => zero < 0 && progress(f, `Đang chuẩn bị giọng hát… ${Math.round(f * 100)}%`),
      () => id !== playId,
      (audio, _from, to) => {
        const total = audio.length / rate;
        const done = to / rate;
        if (zero < 0) {
          const wall = (performance.now() - t0) / 1000;
          if (to < audio.length && (wall < 1 || done < 1.5)) return;
          const speedup = (done / Math.max(wall, 1e-3)) * 0.8;
          const wait = Math.max(0.25, (total - done) / speedup - (total - done) + 0.5);
          zero = c.currentTime + wait;
          begin(zero, total);
        }
        pending(audio, to, to === audio.length);
      },
    );
    if (id !== playId) return;
    vocal = { key, audio: r.audio, rate, peak: r.peak };
  } catch (e) {
    if ((e as Error).message !== "cancelled") note(`Lỗi: ${(e as Error).message}`);
  } finally {
    if (id === playId || !playing) {
      busy = false;
      setBusy(false);
    }
  }
}

function stop(): void {
  playId++;
  if (!playing) return;
  clearInterval(playing.timer);
  for (const s of playing.srcs) {
    try {
      s.stop();
    } catch {
      // not started
    }
  }
  if (ctx) player?.stopAll(ctx);
  playing = null;
  $("play").textContent = "Hát";
  draw();
}

async function exportWav(): Promise<void> {
  if (busy || !smf) return;
  busy = true;
  setBusy(true);
  try {
    if (!(await renderIfNeeded())) return;
    if (!(await ensureSoundFont())) played.clear(), renderTracks();
    const notes = band();
    const rate = 48000;
    const end = songEnd(notes) + PRE_ROLL + 0.5;
    const oc = new OfflineAudioContext(2, Math.ceil(end * rate), rate);
    const master = oc.createDynamicsCompressor();
    master.threshold.value = -6;
    master.ratio.value = 8;
    master.connect(oc.destination);
    if (vocal) {
      const buf = oc.createBuffer(1, vocal.audio.length, vocal.rate);
      buf.copyToChannel(vocal.audio as Float32Array<ArrayBuffer>, 0);
      const s = oc.createBufferSource();
      s.buffer = buf;
      const g = oc.createGain();
      g.gain.value = vocalGain(vocal.peak);
      s.connect(g).connect(master);
      s.start(0);
    }
    if (player && notes.length) {
      const mus = oc.createGain();
      mus.gain.value = (num("mvol") / 100) * 0.7;
      mus.connect(master);
      const o = { shift: shiftAll(), speed: speed() };
      for (const n of notes) player.play(oc, mus, n, PRE_ROLL, o);
    }
    progress(0.5, "Đang trộn nhạc nền và giọng hát…");
    const out = await oc.startRendering();
    const file = wav([out.getChannelData(0), out.getChannelData(1)], rate);
    const saved = await save(`${fileName || "chimera"}-sung.wav`, file);
    progress(1, saved.endsWith(".zip") ? `Đã xuất ${saved} (file WAV nằm trong file zip)` : `Đã xuất ${saved}`);
  } catch (e) {
    note(`Lỗi khi xuất: ${(e as Error).message}`);
  } finally {
    busy = false;
    setBusy(false);
  }
}

/** Saves the file; resolves to the name it went out as. */
async function save(name: string, bytes: Uint8Array): Promise<string> {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "audio/wav" });
  const claude = (window as unknown as { claude?: { use: (n: string) => Promise<{ save: (f: { filename: string; data: Blob }) => Promise<unknown> } | null> } }).claude;
  if (claude) {
    const d = await claude.use("downloads").catch(() => null);
    if (d) {
      // claude.ai pages download no .wav files: the WAV goes inside a .zip (stored, not compressed)
      const zipped = zip(name, bytes);
      const zipName = name.replace(/\.wav$/i, "") + ".zip";
      await d.save({ filename: zipName, data: new Blob([zipped as Uint8Array<ArrayBuffer>], { type: "application/zip" }) });
      return zipName;
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return name;
}

// ------------------------------------------------------------------ the roll

function draw(): void {
  const cv = $("roll") as HTMLCanvasElement;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  const dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr)) cv.width = Math.round(w * dpr);
  if (cv.height !== Math.round(h * dpr)) cv.height = Math.round(h * dpr);
  const g = cv.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!smf) return;
  const sp = speed();
  const all = smf.tracks.flatMap((t, i) => (played.has(i) || i === vocalTrack ? t.notes.filter((n) => n.channel !== 9) : []));
  const now = playing && ctx ? ctx.currentTime - playing.zero : -1;
  const span = 12; // seconds shown
  const left = now >= 0 ? Math.max(0, now - span * 0.25) : 0;
  const keys = [...all.map((n) => n.midi), ...melody.map((m) => m.midi)];
  const lo = Math.min(...keys, 48) - 2, hi = Math.max(...keys, 72) + 2;
  const y = (k: number) => h - 8 - ((k - lo) / (hi - lo)) * (h - 24);
  const x = (t: number) => ((t / sp - left) / span) * w;
  const css = getComputedStyle(document.documentElement);
  g.fillStyle = css.getPropertyValue("--band").trim();
  for (const n of all) {
    if (smf.tracks[vocalTrack]?.notes.includes(n)) continue;
    const x0 = x(n.t), x1 = x(n.t + n.dur);
    if (x1 < 0 || x0 > w) continue;
    g.fillRect(x0, y(n.midi) - 2, Math.max(2, x1 - x0 - 1), 3);
  }
  const bySyl = new Map(assigned.map((a) => [a.note, a]));
  g.font = "600 12px system-ui, sans-serif";
  melody.forEach((m, i) => {
    const x0 = x(m.t), x1 = x(m.t + m.dur);
    if (x1 < 0 || x0 > w) return;
    const a = bySyl.get(i);
    const on = now >= m.t / sp && now < (m.t + m.dur) / sp;
    g.fillStyle = skip.has(i) || !a?.syl ? css.getPropertyValue("--dim").trim() : on ? css.getPropertyValue("--hot").trim() : css.getPropertyValue("--accent").trim();
    g.fillRect(x0, y(m.midi) - 5, Math.max(3, x1 - x0 - 1), 9);
    if (a?.syl && !a.syl.melisma) {
      g.fillStyle = css.getPropertyValue("--ink").trim();
      g.fillText(a.syl.text, x0, y(m.midi) - 9);
    }
  });
  if (now >= 0) {
    g.fillStyle = css.getPropertyValue("--hot").trim();
    g.fillRect(x(now * sp), 0, 2, h);
  }
}

// ------------------------------------------------------------------ status

function status(s: string): void {
  $("status").textContent = s;
}
function note(s: string): void {
  $("note").textContent = s;
}
function progress(f: number, label: string): void {
  ($("bar") as HTMLElement).style.width = `${Math.round(f * 100)}%`;
  status(label);
}
function setBusy(b: boolean): void {
  for (const id of ["play", "wav"]) ($(id) as HTMLButtonElement).disabled = b;
}

// ------------------------------------------------------------------ wiring

function wire(): void {
  const file = $("file") as HTMLInputElement;
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    if (f) openMidi(new Uint8Array(await f.arrayBuffer()), f.name);
    file.value = "";
  });
  $("demo").addEventListener("click", () => openMidi(demoMidi(), "Twinkle Twinkle Little Star.mid"));
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (/\.sf2$/i.test(f.name)) loadSf2File(f);
    else openMidi(new Uint8Array(await f.arrayBuffer()), f.name);
  });
  $("tracks").addEventListener("change", (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === "voice") pickVocal(Number(t.value));
    else if (t.dataset.play) {
      const i = Number(t.dataset.play);
      if (t.checked) played.add(i);
      else played.delete(i);
      draw();
    }
  });
  $("map").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    const i = Number(b.dataset.n);
    if (skip.has(i)) skip.delete(i);
    else skip.add(i);
    remap();
  });
  let timer = 0;
  $("lyrics").addEventListener("input", () => {
    clearTimeout(timer);
    timer = window.setTimeout(relyric, 250);
  });
  $("midilyrics").addEventListener("click", () => {
    if (!smf) return;
    ($("lyrics") as HTMLTextAreaElement).value = lyricsOf(smf.tracks[vocalTrack]) || smf.tracks.map(lyricsOf).find((x) => x) || "";
    relyric();
  });
  $("lang").addEventListener("change", relyric);
  $("tones").addEventListener("input", () => {
    $("tones-v").textContent = `${num("tones")}%`;
    clearTimeout(timer);
    timer = window.setTimeout(relyric, 150);
  });
  $("extra").addEventListener("change", remap);
  $("sustain-on").addEventListener("change", remap);
  $("sustain").addEventListener("input", () => {
    if (($("sustain-on") as HTMLInputElement).checked) remap();
  });
  $("noskip").addEventListener("click", () => {
    skip = new Set();
    remap();
  });
  for (const id of ["octave", "transpose", "tempo"]) $(id).addEventListener("input", () => (showOctave(), remap()));
  for (const id of ["vibrato", "vvol", "mvol"]) $(id).addEventListener("input", showOctave);
  $("body").addEventListener("change", () => {
    ($("octave") as HTMLInputElement).value = String(suggestOctave(melody, BODIES[($("body") as HTMLSelectElement).value].center));
    showOctave();
    remap();
  });
  $("robot").addEventListener("change", () => {
    ($("vibrato") as HTMLInputElement).disabled = ($("robot") as HTMLInputElement).checked;
  });
  $("play").addEventListener("click", play);
  $("stop").addEventListener("click", stop);
  $("wav").addEventListener("click", exportWav);
  const sfFile = $("sffile") as HTMLInputElement;
  sfFile.addEventListener("change", () => {
    const f = sfFile.files?.[0];
    if (f) loadSf2File(f);
    sfFile.value = "";
  });
  new ResizeObserver(draw).observe($("roll"));
}

async function loadSf2File(f: File): Promise<void> {
  try {
    setSoundFont(new SoundFont(await f.arrayBuffer()), f.name);
    note(`Nhạc nền dùng soundfont ${f.name}.`);
  } catch (e) {
    note(`Không đọc được soundfont: ${(e as Error).message}`);
  }
}

wire();
showOctave();
boot().catch((e) => status(`Không tải được engine: ${(e as Error).message}`));
void sfName;
