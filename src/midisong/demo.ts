/**
 * The page's demo song: "Twinkle, Twinkle, Little Star" (a traditional tune), as a format-1 MIDI
 * file with four tracks: the melody with its lyrics, piano chords, bass and drums.
 */

function vlq(v: number): number[] {
  const out = [v & 0x7f];
  while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
  return out;
}

type Ev = [tick: number, bytes: number[]];

function track(name: string, evs: Ev[]): number[] {
  const nm = [...new TextEncoder().encode(name)];
  const body: number[] = [0, 0xff, 0x03, nm.length, ...nm];
  evs.sort((a, b) => a[0] - b[0] || (a[1][0] & 0xf0) - (b[1][0] & 0xf0));
  let last = 0;
  for (const [t, b] of evs) {
    body.push(...vlq(t - last), ...b);
    last = t;
  }
  body.push(0, 0xff, 0x2f, 0);
  const n = body.length;
  return [0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...body];
}

const Q = 480;
const note = (evs: Ev[], ch: number, t: number, len: number, key: number, vel: number) => {
  evs.push([t, [0x90 | ch, key, vel]], [t + len - 10, [0x80 | ch, key, 0]]);
};

export function demoMidi(): Uint8Array {
  const tune: [number, number][] = [
    [60, 1], [60, 1], [67, 1], [67, 1], [69, 1], [69, 1], [67, 2],
    [65, 1], [65, 1], [64, 1], [64, 1], [62, 1], [62, 1], [60, 2],
    [67, 1], [67, 1], [65, 1], [65, 1], [64, 1], [64, 1], [62, 2],
    [67, 1], [67, 1], [65, 1], [65, 1], [64, 1], [64, 1], [62, 2],
    [60, 1], [60, 1], [67, 1], [67, 1], [69, 1], [69, 1], [67, 2],
    [65, 1], [65, 1], [64, 1], [64, 1], [62, 1], [62, 1], [60, 2],
  ];
  const words = [
    "Twin-", "kle", "twin-", "kle", "lit-", "tle", "star,\n", "how", "I", "won-", "der", "what", "you", "are.\n",
    "Up", "a-", "bove", "the", "world", "so", "high,\n", "like", "a", "dia-", "mond", "in", "the", "sky.\n",
    "Twin-", "kle", "twin-", "kle", "lit-", "tle", "star,\n", "how", "I", "won-", "der", "what", "you", "are.",
  ];
  // one chord per two beats: C F C G ...
  const chords: number[][] = [];
  const C = [48, 52, 55], F = [48, 53, 57], G = [47, 50, 55], Am = [45, 48, 52];
  const prog = [C, C, F, C, F, C, G, C, C, F, C, G, C, F, C, G, C, F, C, G, C, C, F, C, F, C, G, C];
  for (const c of prog) chords.push(c);
  const mel: Ev[] = [[0, [0xc0, 73]]]; // flute plays the line if it's not sung
  const pno: Ev[] = [[0, [0xc1, 0]], [0, [0xb1, 7, 90]]];
  const bass: Ev[] = [[0, [0xc2, 33]], [0, [0xb2, 7, 110]]];
  const drm: Ev[] = [[0, [0xb9, 7, 100]]];
  let t = 0;
  tune.forEach(([k, b], i) => {
    const w = new TextEncoder().encode(words[i]);
    mel.push([t, [0xff, 0x05, ...vlq(w.length), ...w]]);
    note(mel, 0, t, b * Q, k, 100);
    t += b * Q;
  });
  const total = t;
  for (let bar = 0; bar * 2 * Q < total; bar++) {
    const c = chords[bar % chords.length] ?? Am;
    const at = bar * 2 * Q;
    for (const k of c) note(pno, 1, at, 2 * Q, k + 12, 70);
    note(bass, 2, at, Q, c[0] - 12, 100);
    note(bass, 2, at + Q, Q, c[0] - 12 + 7, 90);
    note(drm, 9, at, Q / 2, 36, 110);
    note(drm, 9, at + Q, Q / 2, 38, 100);
    for (let h = 0; h < 4; h++) note(drm, 9, at + (h * Q) / 2, Q / 4, 42, 70);
  }
  const tempo: Ev[] = [[0, [0xff, 0x51, 3, 0x09, 0x27, 0xc0]]]; // 100 bpm
  const tracks = [track("Tempo", tempo), track("Melody (sing me)", mel), track("Piano", pno), track("Bass", bass), track("Drums", drm)];
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, (Q >> 8) & 255, Q & 255];
  return new Uint8Array([...head, ...tracks.flat()]);
}
