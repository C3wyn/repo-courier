// Git-Blob-SHA-1. Eigene Umsetzung, weil `crypto.subtle` nur in sicheren Kontexten existiert und
// für Obsidian auf iOS nicht zugesichert ist. Dient dem Vergleich von Inhalten, nicht der Sicherheit.

/** Wie `git hash-object`: SHA-1 über „blob <Länge>\0<Inhalt>“. */
export function gitBlobSha(content: Uint8Array): string {
  const header = new TextEncoder().encode(`blob ${content.length}\0`);
  const length = header.length + content.length;
  // Auffüllen auf ganze 64-Byte-Blöcke: 0x80, Nullen, Länge in Bit als 64-Bit-Zahl.
  const bytes = new Uint8Array((Math.floor((length + 8) / 64) + 1) * 64);
  bytes.set(header);
  bytes.set(content, header.length);
  bytes[length] = 0x80;
  const view = new DataView(bytes.buffer);
  view.setUint32(bytes.length - 8, Math.floor(length / 0x20000000));
  view.setUint32(bytes.length - 4, (length * 8) >>> 0);

  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const words = new Int32Array(80);
  const rotate = (value: number, bits: number) => (value << bits) | (value >>> (32 - bits));
  for (let block = 0; block < bytes.length; block += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getInt32(block + i * 4);
    for (let i = 16; i < 80; i++) {
      words[i] = rotate(words[i - 3]! ^ words[i - 8]! ^ words[i - 14]! ^ words[i - 16]!, 1);
    }
    let [a, b, c, d, e] = state as [number, number, number, number, number];
    for (let i = 0; i < 80; i++) {
      const [f, k] =
        i < 20
          ? [(b & c) | (~b & d), 0x5a827999]
          : i < 40
            ? [b ^ c ^ d, 0x6ed9eba1]
            : i < 60
              ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
              : [b ^ c ^ d, 0xca62c1d6];
      const next = (rotate(a, 5) + f + e + k + words[i]!) | 0;
      e = d;
      d = c;
      c = rotate(b, 30);
      b = a;
      a = next;
    }
    [a, b, c, d, e].forEach((value, i) => (state[i] = (state[i]! + value) | 0));
  }
  return state.map((value) => (value >>> 0).toString(16).padStart(8, "0")).join("");
}
