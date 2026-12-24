import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

process.chdir(path.join(import.meta.dirname, '..'));
const repo = 'ryuuasu/interplay-releases';
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const encode = data => JSON.stringify(data, null, 2) + '\n';
const [mode, arg, file] = process.argv.slice(2);
const pkg = json('package.json'), lock = json('package-lock.json');
const conf = json('src-tauri/tauri.conf.json'), history = json('src/releases.json');
const cargo = read('src-tauri/Cargo.toml'), cargoLock = read('src-tauri/Cargo.lock');
const version = pkg.version;
const valid = v => /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(v);
function newer(a, b) {
  assert(valid(a) && valid(b), 'Нужна версия вида 0.3.0');
  const diff = a.split('.').map((n, i) => Number(n) - Number(b.split('.')[i]));
  return diff.find(Boolean) > 0;
}
const oldVersion = 'version = "' + version + '"';
const lockEntry = /name = "interplay"\r?\nversion = "[^"]+"/;
assert(valid(version) && conf.version === version && lock.version === version &&
  lock.packages[''].version === version && history[0].version === version &&
  cargo.match(/^version = .*$/m)?.[0] === oldVersion &&
  cargoLock.match(lockEntry)?.[0].endsWith(oldVersion), 'Версии проекта расходятся');

if (mode === 'prepare') {
  assert(newer(arg, version), 'Укажите следующую версию');
  const next = 'version = "' + arg + '"';
  history.unshift({version:arg, announce:true, features:[], fixes:[]});
  pkg.version = lock.version = lock.packages[''].version = arg;
  fs.writeFileSync('package.json', encode(pkg));
  fs.writeFileSync('package-lock.json', encode(lock));
  fs.writeFileSync('src-tauri/tauri.conf.json', read('src-tauri/tauri.conf.json').replace(/"version"\s*:\s*"[^"]+"/, '"version": "' + arg + '"'));
  fs.writeFileSync('src-tauri/Cargo.toml', cargo.replace(oldVersion, next));
  fs.writeFileSync('src-tauri/Cargo.lock', cargoLock.replace(lockEntry, s => s.replace(oldVersion, next)));
  fs.writeFileSync('src/releases.json', encode(history));
  console.log('Заполните src/releases.json перед сборкой ' + arg);
} else {
  assert(mode === 'publish' && ['windows','android','ios'].includes(arg) && file,
    'npm run publish:update -- android "путь к APK"');
  publish(arg);
}

function publish(platform) {
  const ext = {windows:'exe',android:'apk',ios:'ipa'}[platform];
  assert(path.extname(file).toLowerCase() === '.' + ext && fs.statSync(file).isFile(), 'Неверный тип файла');
  if (platform === 'android') {
    const metadata = path.join(path.dirname(file), 'output-metadata.json');
    if (fs.existsSync(metadata)) {
      const build = json(metadata);
      const apk = build.elements.find(item => item.outputFile === path.basename(file));
      assert(build.applicationId === conf.identifier && build.variantName === 'universalRelease' &&
        apk?.versionName === version, 'Нужен универсальный релизный APK INTERPLAY ' + version + '. Пересоберите Android.');
    } else {
      assert(path.basename(file) === 'INTERPLAY-' + version + '.apk', 'Укажите оригинальный APK рядом с output-metadata.json или проверенный INTERPLAY-' + version + '.apk');
    }
  }
  const size = fs.statSync(file).size;
  assert(size > 0 && size <= 536870912, 'Допустим размер до 512 МБ');
  const {features,fixes,announce} = history[0];
  assert(typeof announce === 'boolean' && Array.isArray(features) && Array.isArray(fixes) &&
    features.length + fixes.length && [...features,...fixes].every(x => typeof x === 'string' && x.trim()), 'Заполните описание релиза');
  const key = crypto.createPrivateKey(fs.readFileSync(process.env.INTERPLAY_UPDATE_KEY ||
    path.join(os.homedir(), '.interplay', 'updates-ed25519.pem')));
  const pub = crypto.createPublicKey(key);
  assert.equal(Buffer.from(pub.export({format:'jwk'}).x,'base64url').toString('hex'),
    read('src-tauri/src/update-public.key.txt').trim(), 'Ключ подписи не соответствует приложению');
  const bytes = fs.readFileSync(file);
  assert(bytes.subarray(0,2).toString() === (ext === 'exe' ? 'MZ' : 'PK'), 'Формат файла не соответствует платформе');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const notice = platform === 'android' && version === '0.2.2'
    ? 'Google Play Защита блокировала предыдущий APK 0.2.1. Если увидите предупреждение, отмените установку и оставьте защиту включённой.'
    : '';
  const payload = JSON.stringify({platform,version,features:notice ? [notice,...features] : features,fixes,size,sha256});
  const signature = crypto.sign(null,Buffer.from(payload),key).toString('hex');
  const content = Buffer.from(JSON.stringify({payload,signature}));
  assert(content.length <= 65536, 'Сократите описание');
  const bundled = '../gh-interplay/bin/gh.exe';
  const cli = process.env.GH_PATH || (fs.existsSync(bundled) ? path.resolve(bundled) : 'gh');
  function gh(args,input,missing=false) {
    const result = spawnSync(cli,args,{input,encoding:'utf8',env:{...process.env,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'}});
    if (result.error) throw result.error;
    if (result.status === 0) return result.stdout.trim();
    if (missing && result.stderr.includes('HTTP 404')) return null;
    throw Error(result.stderr || 'Ошибка GitHub CLI');
  }
  const get = endpoint => JSON.parse(gh(['api',endpoint],undefined,true));
  assert.equal(get('user')?.login.toLowerCase(),repo.split('/')[0], 'Войдите в GitHub CLI под владельцем репозитория');
  const api = 'repos/' + repo;
  if (!get(api)) gh(['repo','create',repo,'--public','--add-readme']);
  const meta = get(api);
  assert(meta?.visibility === 'public' && meta.default_branch === 'main', 'Нужен публичный репозиторий с веткой main');
  const endpoint = api + '/contents/' + platform + '.json';
  const prior = get(endpoint);
  if (prior) {
    const prev = JSON.parse(Buffer.from(prior.content,'base64').toString());
    assert(crypto.verify(null,Buffer.from(prev.payload),pub,Buffer.from(prev.signature,'hex')), 'Неверная подпись предыдущего релиза');
    assert(newer(version,JSON.parse(prev.payload).version), 'Версия уже опубликована или устарела');
  }
  const tag = 'v' + version + '-' + platform;
  const name = 'INTERPLAY-' + version + '.' + ext;
  const notes = (notice ? '> [!WARNING]\n> ' + notice + '\n\n' : '') +
    [['Новое',features],['Исправления',fixes]].filter(([,xs]) => xs.length)
    .map(([title,xs]) => '## ' + title + '\n' + xs.map(x => '- ' + x).join('\n')).join('\n\n');
  const releasePath = api + '/releases/tags/' + tag;
  if (!get(releasePath)) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'interplay-'));
    const asset = path.join(dir,name);
    try {
      fs.writeFileSync(asset,bytes,{flag:'wx'});
      gh(['release','create',tag,asset,'--repo',repo,'--target','main','--title','INTERPLAY ' + version + ' · ' + platform,'--notes-file','-'],notes);
    } finally {
      fs.rmSync(asset,{force:true});
      fs.rmdirSync(dir);
    }
  }
  const release = get(releasePath);
  const asset = release?.assets.find(a => a.name === name);
  assert(asset && asset.size === size && asset.digest === 'sha256:' + sha256, 'Проверьте файл в GitHub Releases. Манифест не опубликован');
  gh(['api',endpoint,'--method','PUT','--input','-'], JSON.stringify({
    branch:'main',message:'INTERPLAY ' + tag,sha:prior?.sha,content:content.toString('base64')
  }));
  console.log(release.html_url);
  // Keep the other platforms' links and any safety notices intact.
  try {
    const readmePath = api + '/contents/README.md';
    const page = get(readmePath);
    const markdown = Buffer.from(page.content, 'base64').toString('utf8');
    const [label, badge, color] = {
      windows:['Windows','Windows','397BEC'],
      android:['Android','Android','189B83'],
      ios:['iPhone и iPad','iOS','9164E8']
    }[platform];
    const prefix = '| **' + label + '**';
    const row = markdown.split('\n').find(line => line.startsWith(prefix));
    assert(row, 'Нет строки платформы');
    if (platform === 'android' && markdown.includes('Предупреждение Play Защиты')) {
      console.warn('Предупреждение Android сохраняется до ручного пересмотра. Проверьте README.');
      return;
    }
    const type = ext.toUpperCase();
    const url = 'https://github.com/' + repo + '/releases/download/' + tag + '/' + name;
    const button = '[![Скачать ' + type + '](https://img.shields.io/badge/' + badge + '-' + type + '-' + color + '?style=for-the-badge&labelColor=151D3B)](' + url + ')';
    const updated = markdown.replace(row, row.split('|').slice(0,2).join('|') + '| ' + version + ' | ' + button + ' |');
    if (updated !== markdown) gh(['api',readmePath,'--method','PUT','--input','-'],JSON.stringify({
      branch:'main',message:'Update download link for ' + tag,sha:page.sha,content:Buffer.from(updated).toString('base64')
    }));
  } catch (error) {
    console.warn('Релиз опубликован. Проверьте ссылку в README.', error.message);
  }
}
