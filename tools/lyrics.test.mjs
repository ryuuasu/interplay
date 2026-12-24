import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const source = readFileSync(new URL('../src/lyrics-timing.js', import.meta.url), 'utf8');
const { compile, fromPlain, locate, activeLine, plainProgress } = runInNewContext(source + '\nLyricTimeline');

test('preserves milliseconds, repeated verses, offset and silent gaps', () => {
  const rows = compile('[offset:+120]\n[00:01.12][00:11.12]Раз <00:01.425>два<00:02.120>\n[00:14.00]', 180);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].words[1].start, 1.305);
  assert.equal(rows[1].words[1].start, 11.305);
  assert.equal(rows[0].end, 2);
  assert.equal(rows[1].end, 12);
  assert.equal(locate(rows[0].words, 1.305, 'start'), 1);
  assert.equal(locate(rows[0].words, 1.304, 'start'), 0);
  assert.equal(locate(rows, 0, 'time'), -1);
});

test('keeps internal pauses and syllables, without inserting spaces', () => {
  const [line] = compile('[00:01.00]При<00:01.11>вет <00:01.50><00:02.01>мир<00:02.66>', 30);
  assert.equal(line.words[0].space, false);
  assert.equal(line.words[1].end, 1.5);
  assert.equal(line.words[2].start, 2.01);
  assert.equal(line.end, 2.66);
});

test('accepts enhanced lyrics without a duplicate line anchor', () => {
  const [line] = compile('<00:01.35>One <00:01.83>two<00:02.50>', 80);
  assert.equal(line.time, 1.35);
  assert.equal(line.words[1].start, 1.83);
  assert.equal(line.words[1].end, 2.5);
  assert.equal(line.estimated, false);
});

test('accepts bracketed words and does not stretch estimated lyrics through an outro', () => {
  const rows = compile('[00:01.00]Раз [00:01.25]два[00:02.5]\n[00:04.0]Новая строка\n[00:07.0]\n[00:09.0]Финал', 120);
  assert.equal(rows[0].words[1].start, 1.25);
  assert.equal(rows[0].end, 2.5);
  assert.equal(rows[1].estimated, true);
  assert.ok(rows[1].end <= 7);
  assert.ok(rows[2].end < 12);
});

test('line sync holds real LRC anchors, with explicit instrumental gaps', () => {
  const lines=compile('[00:01.00]First line\n[00:04.25]Second line\n[00:06.00]\n[00:09.10]Third line',20);
  assert.equal(activeLine(lines,.8),-1);
  assert.equal(activeLine(lines,1),0);
  assert.equal(activeLine(lines,4.24),0);
  assert.equal(activeLine(lines,4.25),1);
  assert.equal(activeLine(lines,6.1),-1);
  assert.equal(activeLine(lines,9.1),2);
  assert.equal(lines[1].time,4.25);
  assert.equal(lines[1].estimated,true);
});
test('plain lyrics distribute non-empty lines evenly between 8% and 94%', () => {
  const lines = fromPlain(' One two\r\n\r\nДва три \n', 100);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].estimated, true);
  assert.equal(lines[0].timed, false);
  assert.equal(lines[0].time, 8);
  assert.equal(lines[0].words[0].end, 29.5);
  assert.equal(lines[0].end, 51);
  assert.equal(lines[1].time, 51);
  assert.equal(lines[1].words[1].end, 94);
  assert.equal(activeLine(lines, 7.999), -1);
  assert.equal(activeLine(lines, 93.99), 1);
  assert.equal(activeLine(lines, 94), -1);
  assert.equal(activeLine(lines, 20), 0);
  assert.equal(fromPlain('Just one', 50)[0].end, 47);
});

test('word interpolation is continuous between exact anchors across wrapped lines', () => {
  const [a, b] = compile('[00:02]a bbb\n[00:10]<00:10>Два три <00:12>четыре<00:13.6>', 15);
  assert.equal(a.words[0].end, 4);
  assert.equal(a.words[1].start, 4);
  assert.equal(a.words[1].end, 10);
  assert.equal(b.estimated, true);
  assert.equal(b.words[0].end, 11);
  assert.equal(b.words[1].end, 12);
  assert.equal(b.words[2].start, 12);
  assert.equal(b.end, 13.6);
  assert.equal(locate(b.words, 12.5, 'start'), 2);
  assert.equal(locate(b.words, 10.1, 'start'), 0);
});

test('combining accents and adjacent ideographs preserve text and timing', () => {
  const [line] = fromPlain('е\u0301 你我', 100);
  assert.equal(line.words.length, 3);
  assert.equal(line.words[1].space, false);
  assert.equal(line.words[0].end, 8 + 86 / 3);
  assert.equal(line.words.map(w => w.text + (w.space ? ' ' : '')).join(''), 'е\u0301 你我');
});

test('unknown durations remain readable until metadata arrives', () => {
  for (const duration of [null, 0, -1, Infinity, NaN]) assert.equal(fromPlain('Test', duration).length, 0);
  assert.equal(fromPlain('   \n ', 180).length, 0);
  assert.equal(fromPlain('a\n'.repeat(4001), 180).length, 0);
  assert.equal(compile('First line\nSecond line',100).length,0);
  assert.equal(plainProgress(25,100),.25);
  assert.equal(plainProgress(-1,100),0);
  assert.equal(plainProgress(120,100),1);
  assert.equal(plainProgress(10,Infinity),null);
  assert.equal(plainProgress(10,0),null);
});
