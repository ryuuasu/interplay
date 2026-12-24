import { readFileSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';


// Match Xcode's slots by actual pixel size, including duplicate iPhone/iPad slots.
const root = 'src-tauri/gen/apple';
const icons = new Map();
for (const name of readdirSync('src-tauri/icons/ios').filter(n => n.endsWith('.png'))) {
  const path = 'src-tauri/icons/ios/' + name;
  const png = readFileSync(path);
  const width = png.readUInt32BE(16);
  if (png.readUInt32BE(20) !== width) throw Error('Non-square icon: ' + name);
  icons.set(width, path);
}
const sets = readdirSync(root, { recursive: true }).filter(p => p.endsWith('AppIcon.appiconset/Contents.json'));
if (!sets.length) throw Error('Missing Xcode AppIcon catalog');
for (const path of sets) {
  const manifest = join(root, path);
  const data = JSON.parse(readFileSync(manifest, 'utf8'));
  const dir = join(manifest, '..');
  for (const [i, slot] of data.images.entries()) {
    const pixels = parseFloat(slot.size) * parseFloat(slot.scale || '1');
    const source = icons.get(pixels);
    if (!source) throw Error('Missing INTERPLAY icon for ' + JSON.stringify(slot));
    slot.filename ||= 'INTERPLAY-' + i + '.png';
    copyFileSync(source, join(dir, slot.filename));
  }
  writeFileSync(manifest, JSON.stringify(data, null, 2));
  console.log('Installed INTERPLAY icons:', path, data.images.length);
}

// The generated Tauri target does not declare background audio by default.
const plists = readdirSync(root, { recursive: true }).filter(p => /(^|[\\/])Info\.plist$/.test(p) && !/(^|[\\/])(Pods|build)([\\/]|$)/.test(p));
if (!plists.length) throw Error('Missing iOS target Info.plist');
for (const rel of plists) {
  const plist = join(root, rel);
  let modes = [], existing = false;
  try {
    modes = JSON.parse(execFileSync('plutil', ['-extract', 'UIBackgroundModes', 'json', '-o', '-', plist], {encoding:'utf8', stdio:['ignore','pipe','ignore']}));
    existing = true;
  } catch {}
  if (!Array.isArray(modes)) throw Error('Invalid UIBackgroundModes');
  if (!modes.includes('audio')) {
    execFileSync('plutil', [existing ? '-replace' : '-insert', 'UIBackgroundModes', '-json', JSON.stringify([...modes,'audio']), plist]);
  }
  const actual = JSON.parse(execFileSync('plutil', ['-extract', 'UIBackgroundModes', 'json', '-o', '-', plist], {encoding:'utf8'}));
  if (!actual.includes('audio')) throw Error('Background audio was not added');
}

// Cargo produces a static archive. Keep existing flags when linking the Xcode target.
for (const project of readdirSync(root).filter(name => name.endsWith('.xcodeproj'))) {
  const path = join(root, project, 'project.pbxproj');
  const extra = '-framework MediaPlayer -framework AVFoundation';
  const text = readFileSync(path, 'utf8').replace(/buildSettings = \{([\s\S]*?)\n(\s*)\};/g, (block, body) => {
    if (body.includes(extra)) return block;
    if (/OTHER_LDFLAGS = \(/.test(body))
      return block.replace('OTHER_LDFLAGS = (', 'OTHER_LDFLAGS = ("-framework", "MediaPlayer", "-framework", "AVFoundation",');
    if (/OTHER_LDFLAGS = "/.test(body))
      return block.replace('OTHER_LDFLAGS = "', 'OTHER_LDFLAGS = "' + extra + ' ');
    return block.replace('buildSettings = {', 'buildSettings = {\n\t\t\t\tOTHER_LDFLAGS = "$(inherited) ' + extra + '";');
  });
  writeFileSync(path,text);
  execFileSync('plutil', ['-lint',path]);
}
