'use strict';

// All source timestamps are in the media timeline. Speed changes only affect
// how soon the next screen update is due, never the positions themselves.
const LyricTimeline = (() => {
  const stamp = /\[(\d+):([0-5]\d)(?:[.:](\d{1,3}))?\]/g;
  const inline = /<(\d+):([0-5]\d)(?:[.:](\d{1,3}))?>/g;
  const millis = m => (+m[1] * 60 + +m[2]) * 1000 + Number((m[3] || '').padEnd(3, '0'));

  function parse(text) {
    if (typeof text !== 'string' || !text || text.length > 256 * 1024) return [];
    let budget = 256 * 1024;
    const offset = Number(text.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] || 0);
    const rows = new Map();
    for (let raw of text.split(/\r\n?|\n/)) {
      // Some word-timed files omit the redundant bracketed line anchor.
      raw = raw.trim().replace(/^<(\d+:[0-5]\d(?:[.:]\d{1,3})?)>/, '[$1]');
      // Consecutive leading stamps repeat the verse. Inside the verse both
      // <mm:ss.xx> and [mm:ss.xx] can delimit words.
      const times = [];
      let cursor = 0;
      for (const m of raw.matchAll(stamp)) {
        if (raw.slice(cursor, m.index).trim()) break;
        times.push(millis(m));
        cursor = m.index + m[0].length;
      }
      if (!times.length) continue;
      // Repeated timestamps must not expand an untrusted tag without bound.
      budget -= times.length * raw.length;
      if (budget < 0 || rows.size > 4000) return [];
      const body = raw.slice(cursor).replace(stamp, (_, m, s, f) => '<' + m + ':' + s + '.' + (f || '0') + '>').trim();
      const parts = [];
      let start = times[0], marked = false, carry = '';
      cursor = 0;
      function append(part, end) {
        if (part.trim()) parts.push({ text: part, start, end });
        else if (part && parts.length) parts.at(-1).text += ' ';
      }
      for (const m of body.matchAll(inline)) {
        const boundary = millis(m);
        const part = carry + body.slice(cursor, m.index);
        cursor = m.index + m[0].length;
        if (boundary <= start && (parts.length || part.trim())) {
          // A duplicated or out-of-order marker must not erase the next word.
          carry = part;
          continue;
        }
        carry = '';
        append(part, boundary);
        start = boundary;
        marked = true;
      }
      append(carry + body.slice(cursor), null);
      for (const time of times) {
        const shift = time - times[0] - offset;
        const at = ((parts[0]?.start ?? times[0]) + shift) / 1000;
        if (!Number.isFinite(at)) continue;
        const previous = rows.get(at);
        if (previous && (!parts.length || (previous.marked && !marked))) continue;
        rows.set(at, {
          time: at, marked,
          parts: parts.map(p => ({
            text: p.text, start: (p.start + shift) / 1000,
            end: p.end == null ? null : (p.end + shift) / 1000
          }))
        });
      }
    }
    return [...rows.values()].sort((a,b) => a.time - b.time);
  }

  // Linear fill between adjacent anchors, divided into subranges per word.
  // Separate spans can wrap without restarting the gradient on the next row.
  const graphemes = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  function spread(words, text, start, end, lastLine = false) {
    if (/^\s/u.test(text) && words.length) words.at(-1).space = true;
    const first = words.length;
    let width = 0;
    for (const token of text.match(/\S+\s*/gu) || []) {
      const word = token.trimEnd();
      // Scripts without spaces still need individual fill and wrap points.
      const split = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word);
      const from = width;
      if (!split && /^[\u0021-\u02ff\u0400-\u0482]+$/u.test(word)) {
        width += word.length;
      } else {
        for (const unit of graphemes ? graphemes.segment(word) : word) {
          if (split) words.push({ text: unit.segment ?? unit, space: false, start: width });
          width++;
        }
      }
      if (!split) words.push({ text: word, space: false, start: from });
      words.at(-1).space = word !== token;
    }
    if (!width) return;
    // Only the final open-ended LRC phrase has no next timestamp. Keep
    // the text visible but avoid stretching its last word through an outro.
    const typical = Math.max(.65, width * .12);
    if (lastLine && end - start > Math.max(8, typical * 2.5)) end = start + typical;
    const step = (end - start) / width;
    for (let i = first; i < words.length; i++) {
      const word = words[i];
      word.start = start + word.start * step;
      word.end = i + 1 === words.length ? end : start + words[i + 1].start * step;
    }
  }

  function compile(text, duration) {
    const rows = parse(text);
    const limit = Number.isFinite(duration) && duration > 0 ? duration : Infinity;
    const lines = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row.parts.length || !Number.isFinite(row.time) || row.time >= limit) continue;
      const holdUntil = Math.min(rows[i + 1]?.time ?? Infinity, limit);
      const words = [];
      let estimated = !row.marked;
      for (let j = 0; j < row.parts.length; j++) {
        const part = row.parts[j];
        const next = row.parts[j + 1]?.start ?? holdUntil;
        const end = Math.min(part.end ?? next, next, holdUntil);
        if (!Number.isFinite(part.start) || end <= part.start) continue;
        if (/\S\s+\S/u.test(part.text)) estimated = true;
        spread(words, part.text, part.start, end, part.end == null && i === rows.length - 1);
      }
      if (!words.length || words.at(-1).end <= 0) continue;
      lines.push({time:words[0].start, end:words.at(-1).end, holdUntil, words, timed:row.marked, estimated});
    }
    return lines;
  }

  function fromPlain(text, duration) {
    if (typeof text !== 'string' || text.length > 256 * 1024 ||
        !Number.isFinite(duration) || duration <= 0) return [];
    const rows = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
    if (!rows.length || rows.length > 4000) return [];
    const intro = duration * .08, outro = duration * .94;
    const step = (outro - intro) / rows.length;
    return rows.map((row, i) => {
      const time = intro + i * step;
      const end = i === rows.length - 1 ? outro : intro + (i + 1) * step;
      const words = [];
      spread(words, row, time, end);
      return {time, end, holdUntil: end, words, timed: false, estimated: true};
    });
  }

  // Return the last start at or before t, even if it is followed by a rest.
  function locate(items, t, field) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (items[mid][field] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }
  // Keep the lyric row visible until the next real line anchor. An explicit
  // empty LRC row ends the hold, even through a long instrumental passage.
  function activeLine(lines, time) {
    const i=locate(lines,time,'time');
    return i>=0 && time<lines[i].holdUntil ? i : -1;
  }
  // Reading-only fallback when no usable timeline could be built.
  function plainProgress(time, duration) {
    return Number.isFinite(time) && Number.isFinite(duration) && duration>0
      ? Math.max(0, Math.min(1,time/duration)) : null;
  }
  return { compile, fromPlain, locate, activeLine, plainProgress };
})();
