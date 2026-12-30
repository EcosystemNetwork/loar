/**
 * Tells an audio-only WebM/Matroska file from one that carries pictures.
 *
 * Browsers record the microphone as WebM, the same container used for video,
 * so the upload gate needs the file's own track list; the caller's label
 * proves nothing. This answers true only when the whole file was walked, every
 * track is audio, and nothing unexpected was found (attachments such as cover
 * art, a second file joined on, damaged or cut-off data). Any doubt is false,
 * and the gate then scans the file as video.
 */

const EBML_HEADER = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;
const TRACK_VIDEO = 0xe0;
const AUDIO_TRACK_TYPE = 2;

/** Elements that hold no pictures and can be stepped over. */
const SKIPPABLE = new Set([
  0xec, // Void
  0xbf, // CRC-32
  0x114d9b74, // SeekHead
  0x1549a966, // Info
  0x1c53bb6b, // Cues
  0x1254c367, // Tags
  // Inside a cluster
  0xe7, // Timestamp
  0xa7, // Position
  0xab, // PrevSize
  0xa3, // SimpleBlock
  0xa0, // BlockGroup
]);

interface Element {
  id: number;
  /** Null when the writer left the size open, as live recorders do. */
  size: number | null;
  dataStart: number;
}

function readElement(b: Buffer, at: number, end: number): Element | null {
  if (at >= end) return null;
  const idLength = Math.clz32(b[at]!) - 23;
  if (idLength > 4 || at + idLength >= end) return null;
  const id = b.readUIntBE(at, idLength);

  const sizeAt = at + idLength;
  const sizeLength = Math.clz32(b[sizeAt]!) - 23;
  if (sizeLength > 8 || sizeAt + sizeLength > end) return null;
  let size = b[sizeAt]! & (0xff >> sizeLength);
  let open = size === 0xff >> sizeLength;
  for (let i = 1; i < sizeLength; i++) {
    const byte = b[sizeAt + i]!;
    size = size * 256 + byte;
    open &&= byte === 0xff;
  }
  const dataStart = sizeAt + sizeLength;
  if (open) return { id, size: null, dataStart };
  if (dataStart + size > end) return null;
  return { id, size, dataStart };
}

/** The sized children of an element, or null if any part doesn't parse. */
function children(b: Buffer, start: number, end: number): Array<Element & { end: number }> | null {
  const out: Array<Element & { end: number }> = [];
  for (let at = start; at < end; ) {
    const el = readElement(b, at, end);
    if (!el || el.size === null) return null;
    at = el.dataStart + el.size;
    out.push({ ...el, end: at });
  }
  return out;
}

function tracksAreAudio(b: Buffer, start: number, end: number): boolean {
  const entries = children(b, start, end);
  if (!entries) return false;
  let audioTracks = 0;
  for (const entry of entries) {
    if (entry.id === 0xec || entry.id === 0xbf) continue;
    if (entry.id !== TRACK_ENTRY) return false;
    const fields = children(b, entry.dataStart, entry.end);
    if (!fields || fields.some((f) => f.id === TRACK_VIDEO)) return false;
    const types = fields.filter((f) => f.id === TRACK_TYPE);
    const codecs = fields.filter((f) => f.id === CODEC_ID);
    if (types.length !== 1 || codecs.length !== 1) return false;
    if (types[0]!.size !== 1 || b[types[0]!.dataStart] !== AUDIO_TRACK_TYPE) return false;
    if (!b.toString('latin1', codecs[0]!.dataStart, codecs[0]!.end).startsWith('A_')) return false;
    audioTracks++;
  }
  return audioTracks > 0;
}

export function isAudioOnlyWebm(b: Buffer): boolean {
  const header = readElement(b, 0, b.length);
  if (!header || header.id !== EBML_HEADER || header.size === null) return false;

  const segment = readElement(b, header.dataStart + header.size, b.length);
  if (!segment || segment.id !== SEGMENT) return false;
  // Nothing may follow the segment.
  if (segment.size !== null && segment.dataStart + segment.size !== b.length) return false;

  let sawAudio = false;
  for (let at = segment.dataStart; at < b.length; ) {
    const el = readElement(b, at, b.length);
    if (!el) return false;
    if (el.id === CLUSTER) {
      // Step inside: its size may be open, and its children are skippable.
      at = el.dataStart;
      continue;
    }
    if (el.size === null) return false;
    if (el.id === TRACKS) {
      if (!tracksAreAudio(b, el.dataStart, el.dataStart + el.size)) return false;
      sawAudio = true;
    } else if (!SKIPPABLE.has(el.id)) {
      return false;
    }
    at = el.dataStart + el.size;
  }
  return sawAudio;
}
