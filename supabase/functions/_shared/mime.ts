// Email encoding for Persian and German (after v14.7.0).
//
// denomailer 1.6.0 breaks a long non-ASCII subject over two lines
// without the leading blank a folded header needs. The mail program
// then takes the rest of the headers for the message text: the reader
// sees "=d8=b2…" and no attachment. Its quoted-printable text can also
// lose a byte at the last line break. Both are encoded here instead.

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** A header text as RFC 2047 words of at most 75 characters. */
export function mimeSubject(text: string): string {
  const clean = text.replace(/[\r\n\t]+/g, " ").trim();
  if (/^[\x20-\x7e]*$/.test(clean) && !clean.includes("=?")) return clean;
  const encoder = new TextEncoder();
  const words: string[] = [];
  let part: number[] = [];
  for (const char of clean) {
    const bytes = encoder.encode(char);
    // 45 bytes are 60 base64 characters; a letter is never split.
    if (part.length + bytes.length > 45) {
      words.push(toBase64(new Uint8Array(part)));
      part = [];
    }
    part.push(...bytes);
  }
  if (part.length) words.push(toBase64(new Uint8Array(part)));
  return words.map((word) => `=?UTF-8?B?${word}?=`).join("\r\n ");
}

/** A text or HTML part in base64 lines of 76 characters. */
export function mimePart(mimeType: string, text: string) {
  return {
    mimeType: `${mimeType}; charset="utf-8"`,
    content: (toBase64(new TextEncoder().encode(text)).match(/.{1,76}/g) ?? [])
      .join("\r\n"),
    transferEncoding: "base64",
  };
}
