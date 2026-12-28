import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const {createRadioEngine} = runInNewContext(readFileSync(new URL('../src/recommendation-engine.js', import.meta.url),'utf8')+';({createRadioEngine})');
const now=Date.now(), week=7*86400000;
const songs=Array.from({length:40},(_,i)=>({title:'Song '+i, author:'A'+i, duration:100}));
function engine(extra={}) {
  return createRadioEngine({id:t=>t.title,artist:a=>a,genres:t=>t.tags||[],
    history:[],skips:[],library:()=>[],liked:()=>[],now:()=>now,...extra});
}
const options=list=>list.map(track=>({track,related:false,contextual:true,jitter:0}));
test('cold start, 40/60 across partial results and strict discovery',()=>{
  const liked=songs.slice(0,15);
  const radio=engine({liked:()=>liked});
  const first=radio.choose(options(songs),[],3,'mix','personal');
  const next=radio.choose(options(songs.filter(t=>!first.includes(t))),first,7,'mix','personal');
  assert.equal([...first,...next].filter(t=>liked.includes(t)).length,4);
  assert.equal(radio.choose(options(liked),[],8,'new','personal').length,0);
  assert.equal(engine().choose(options(songs),[],8,'mix','personal').length,8);
});
test('week, session and artist cap hold even with sparse supply',()=>{
  const radio=engine({history:[{t:songs[0],at:now-week+1,seconds:20},{t:songs[1],at:now-week,seconds:20}]});
  assert.equal(radio.heard(songs[0]),true);
  assert.equal(radio.heard(songs[1]),false);
  radio.play(songs[1]);
  assert.equal(radio.heard(songs[1]),true);
  const one=songs.map(t=>({...t,author:'B'}));
  assert.equal(radio.choose(options(one),[],8,'mix','personal').length,8);
  radio.play(one[2]);radio.play(one[3]);
  assert.equal(radio.third(one[4]),true);
  assert.equal(radio.choose(options(one),[],8,'mix','personal').length,8);
});
test('completion, replay, likes, fast skips and context affect ranking',()=>{
  const event=(t,seconds)=>({t,at:now-week,seconds});
  const radio=engine({history:[event(songs[0],80),event(songs[1],81),event(songs[2],81),event(songs[2],85)],
    liked:()=>[songs[3]],skips:[{at:now,artist:'A4',key:'4'}]});
  const p=radio.taste();
  assert.ok(p.artists.get('A2')>p.artists.get('A1') && p.artists.get('A1')>p.artists.get('A0'));
  assert.ok(p.artists.get('A3')>0 && p.artists.get('A4')<0);
  const calm={...songs[4],tags:['ambient']};
  const pool=options([calm,songs[3]]).map(x=>({...x,contextual:false}));
  assert.equal(radio.choose(pool,[],8,'favorites','calm')[0],calm);
});
test('charted tracks outrank search fallback in popular mode',()=>{
  const pool=options(songs);
  pool.at(-1).trending=true;
  assert.equal(engine().choose(pool,[],8,'popular','personal')[0],songs.at(-1));
});

const qualitySource=readFileSync(new URL('../src/track-quality.js',import.meta.url),'utf8');
const engineSource=readFileSync(new URL('../src/recommendation-engine.js',import.meta.url),'utf8');
const queueSource=qualitySource+'\n'+engineSource+'\n'+readFileSync(new URL('../src/radio-queue.js',import.meta.url),'utf8');
const catalog=(title,author='Band',extra={})=>({title,author,duration:180,source:'itunes',signals:{catalog:true},
  catalogSource:'itunes',catalogCredits:[author],recommendationEvidence:'artist',recommendationSeed:'Band',verifiedWave:false,stream_url:'',...extra});
const approved={source:'audius',provider:'audius',stream_url:'https://api.audius.co/v1/tracks/Test123/stream?app_name=INTERPLAY',verifiedWave:true,alternatives:[],fallback_query:''};
function station({liked=[catalog('Liked')],library=[],history=[],search=async()=>[],resolve=async track=>({...track,...approved}),cache={},clock=()=>Date.now(),timers={setTimeout,clearTimeout}}={}) {
  const S={liked,playlists:library.length ? [{tracks:library}] : [],wave:[],daily:[],queue:[],qi:0,personalWaveQueue:false};
  const calls=[], deleted=[];
  const studio={cache:()=>24,allowed:t=>t.title!=='blocked',recentTracks:()=>[],radioOptions:()=>({mode:'mix',mood:'personal'})};
  const api=runInNewContext(queueSource+';({generateWave,requestMoreWave,radioId,resetWave,wavePlan,strictCatalogFetch,strictWaveCandidate,extendCatalogPeers,RecommendationPolicy})',{
    window:{studio},S,savedFiles:new Map(),routeVersion:1,setTimeout:timers.setTimeout,clearTimeout:timers.clearTimeout,queueMicrotask,
    Date:class extends Date { static now(){return clock();} },
    $:()=>({setAttribute(){},removeAttribute(){}}),musicOffline:()=>false,
    invoke:async(name,args)=>{calls.push([name,args]);if(name==='recommend_catalog')return search(args.artist);if(name==='resolve_recommendation')return resolve(args.track);throw new Error(name)},
    catalogSearch:()=>{throw new Error('broad search called')},store:{json:k=>cache[k]??null,setJson(k,v){cache[k]=v}},
    localStorage:{getItem(k){return k in cache?JSON.stringify(cache[k]):null},removeItem(k){deleted.push(k);delete cache[k]}},isCurrentWave:()=>S.personalWaveQueue,
    directStream:t=>t.stream_url?.startsWith('https:'),audioLink:()=>true,keyOf:t=>t.title+'|'+t.author,queryKey:q=>q.toLowerCase(),warmStream(){},renderList(){},paintCatalog(){},
  });
  studio.radio=engine({id:api.radioId,liked:()=>S.liked,library:()=>library,history});
  return {S,studio,calls,deleted,...api};
}
const batch=artist=>Array.from({length:16},(_,i)=>catalog('Track '+i,artist,{recommendationSeed:artist}));
test('no taste issues no network queries, stale generated caches only are removed',async()=>{
  const cache={'wave-preview':{catalog:8},'studio-daily':{catalog:8},likes:['keep'],history:['keep']};
  const {S,calls,deleted,generateWave}=station({liked:[],cache});
  await generateWave(false);assert.equal(S.wave.length,0);assert.equal(calls.length,0);
  assert.deepEqual(deleted,['wave-preview','studio-daily']);assert.deepEqual(cache.likes,['keep']);assert.deepEqual(cache.history,['keep']);
});
test('Wave requires seed artist, verified resolver, language, spam and no owned titles',async()=>{
  const {S,calls,generateWave,requestMoreWave}=station({search:async()=>[
    catalog('Liked'),catalog('Love','Unrelated'),catalog('เพลงใหม่'),catalog('nhạc'),catalog('Nightcore'),catalog('Bad description','Band',{description:'free beat'}),
    catalog('Wrong resolve'),catalog('blocked'),...batch('Band')],resolve:async track=>({...track,author:track.title==='Wrong resolve'?'Fake':track.author,...approved})});
  await generateWave(false);await requestMoreWave(true);
  assert.ok(S.wave.length>0);assert.ok(S.wave.every(t=>t.title.startsWith('Track')&&t.author==='Band'),JSON.stringify(S.wave.map(t=>[t.title,t.author])));
  assert.ok(calls.filter(([n])=>n==='recommend_catalog').every(([,args])=>args.artist==='Band'&&args.title===null));
  assert.ok(calls.filter(([n])=>n==='resolve_recommendation').every(([,a])=>a.track.author==='Band'&&!/Nightcore|เพลง|nhạc|Bad description|Liked/.test(a.track.title)));
});
test('strict script and attached spam tags, exception only for exact liked author',()=>{
  const {RecommendationPolicy:p}=station();const exceptions=p.likedNames([{author:'ศิลปิน'}]);
  for(const name of ['เพลง','Bài hát','เพลง A','مرحبا','हिन्दी','中國','한국','日本語']) assert.equal(p.clean(catalog(name)),false,name);
  for(const name of ['Café','Måneskin','François','Łódź','Кино — Пачка сигарет','Prod. by Artist'])assert.equal(p.clean(catalog(name)),true,name);
  assert.equal(p.clean(catalog('เพลง','ศิลปิน'),exceptions),true);assert.equal(p.clean(catalog('เพลง','ศิลปิน 2'),exceptions),false);
  for(const word of ['sped up','slowed','nightcore','bass boosted','8d audio','remix 2025','dj set','megamix','snippet','тизер','караоке','instrumental','type beat','free beat','prod. beat']) assert.equal(p.clean(catalog('Song','Band',{description:word})),false,word);
});
test('verified collaboration is one hop, no false punctuation split or fake evidence',()=>{
  const {wavePlan,strictWaveCandidate,extendCatalogPeers,RecommendationPolicy:p}=station();const plan=wavePlan();
  const duet=catalog('Duet','Band, Guest',{catalogCredits:['Band','Guest'],...approved});
  const peer=catalog('Peer','Guest',{recommendationSeed:'Guest',catalogCredits:['Guest','Other'],...approved});
  assert.equal(strictWaveCandidate(duet,plan),true);assert.equal(strictWaveCandidate(peer,plan),false);
  assert.deepEqual(Array.from(extendCatalogPeers(plan,[duet])),['Guest']);assert.equal(strictWaveCandidate(peer,plan),true);
  assert.equal(extendCatalogPeers(plan,[peer]).length,0);assert.equal(plan.artists.has('other'),false);
  assert.equal(p.credits('Earth, Wind & Fire').length,1);assert.equal(p.proven(catalog('Fake','Band Cover',{catalogCredits:[]}),plan.artists,plan.exceptions),false);
});
test('late resolver response cannot replace a reset station',async()=>{
  let finish;const stale=new Promise(r=>finish=r);let started;const began=new Promise(r=>started=r);
  const {S,generateWave,resetWave}=station({search:async()=>batch('Band'),resolve:async t=>{started();await stale;return {...t,...approved}}});
  const old=generateWave(false);await began;resetWave();finish();await old;assert.equal(S.wave.length,0);
});

const {TrackQualityFilter,PopularityScorer,filterQualityTracks}=runInNewContext(
  qualitySource+';({TrackQualityFilter,PopularityScorer,filterQualityTracks})');
const single={title:'One Way Ticket',author:'ONDA ANDAR',duration:180,source:'soundcloud',plays:5000,likes:100};
test('radio enforces both duration boundaries and Unicode spam patterns on both fields',()=>{
  for (const duration of [75,420]) assert.ok(TrackQualityFilter.accepts({...single,duration}));
  for (const duration of [0,74,421,undefined,NaN]) assert.ok(!TrackQualityFilter.accepts({...single,duration}));
  for (const phrase of ['Set Wesley Alemão 3.0','10 min de Freestyle','Best Deep House 2026 — топовые треки',
    'Top Hits Do Momento / Sigam 🔴','DJSET','megaMix','non-stop','Mix 202','Mix 2026','Best of','Новые хиты',
    'ЛУЧШИЕ РЕЛИЗЫ','сборник','подкаст','Podcast','Interview','Интервью','Hour Mix','Full Album',
    'Альбом целиком','Snippet','Сниппет','Teaser','Тизер','караоке','Karaoke','Instrumental cover','Ringtone','Рингтон']) {
    for (const field of ['title','author'])
      assert.equal(TrackQualityFilter.accepts({...single,[field]:phrase}),false,phrase);
  }
  for(const author of ['Test / sigam','band/FOLLOW','follow me','Singer / Subscribe','music / promo','🔥','B🌍','Name🏅','HIP HOP HITS'])
    assert.equal(TrackQualityFilter.accepts({...single,author}),false,author);
  assert.equal(TrackQualityFilter.accepts({...single,title:'a'.repeat(86)}),false);
  assert.ok(TrackQualityFilter.accepts({...single,title:'Set Fire to the Rain',author:'AC/DC'}));
});
test('unknown is not zero, low counters override verification, catalog copy wins',()=>{
  const unknown={title:'X',author:'Band',duration:140,source:'open'};
  assert.equal(TrackQualityFilter.accepts(unknown),false);
  assert.ok(TrackQualityFilter.accepts({...unknown,signals:{catalog:true}}));
  assert.ok(TrackQualityFilter.accepts({...unknown,signals:{verified:true,plays:null,likes:null}}));
  for (const extra of [{plays:4999},{likes:99},{plays:0,verified:true},{popularity:0},{signals:{likes:1,catalog:true}}])
    assert.equal(TrackQualityFilter.accepts({...single,...extra}),false);
  assert.ok(PopularityScorer.score({...single,likes:240})>PopularityScorer.score(single));
  const official={...single,signals:{catalog:true}};
  assert.equal(filterQualityTracks([single,official],t=>t.title)[0],official);
});
test('all bad candidates leave an empty queue, not fallback charts',async()=>{
 const {S,calls,generateWave}=station({search:async q=>batch(q).map(t=>({...t,duration:700}))});
 await generateWave(false);assert.equal(S.wave.length,0);assert.ok(calls.every(([name])=>name==='recommend_catalog'));
});

test('recommendation audio allowlist rejects blocked providers, fake badges and fallback URLs',()=>{
 const {RecommendationPolicy:p,wavePlan,strictWaveCandidate}=station();const plan=wavePlan();
 const good=catalog('Clean','Band',approved);const sc=catalog('SC','Band',{...approved,source:'soundcloud',provider:'soundcloud',stream_url:'sc_api:https://api-v2.soundcloud.com/media/soundcloud:tracks:1234/hash_XYZ/stream/hls?client_id=abc'});
 assert.equal(strictWaveCandidate(good,plan),true);assert.equal(strictWaveCandidate(sc,plan),true);
 assert.equal(p.sourceLabel(good),'iTunes \u00b7 Audius');assert.equal(p.sourceLabel(sc),'iTunes \u00b7 SoundCloud');
 for (const bad of [
   ...['hitmotop','muzofond','mp3party','open','mp3','unknown'].flatMap(source=>[{source},{provider:source}]),
   {provider:'soundcloud'},{catalogSource:'hitmotop'},{verifiedWave:false},{stream_url:'https://api.audius.co.evil.example/v1/tracks/1/stream'},
   {stream_url:'https://rus.hitmotop.com/song/123'},{stream_url:'http://api.audius.co/v1/tracks/X/stream'},
   {stream_url:'https://api.audius.co/v1/tracks/Test123/stream'},{stream_url:'https://api.audius.co/v1/tracks/Test123/stream?app_name=INTERPLAY&url=evil'},{stream_url:'https://api.audius.co/v1/tracks/Test123/stream?app_name=INTERPLAY#x'},
   {alternatives:['https://rus.hitmotop.com/song/123']},{fallback_query:'Artist Song'},
 ]) assert.equal(strictWaveCandidate({...good,...bad},plan),false,JSON.stringify(bad));
 assert.equal(p.allowedAudio({...sc,stream_url:'sc_api:https://api-v2.soundcloud.com.evil.example/media/soundcloud:tracks:123/token/stream/hls'}),false);
 assert.equal(p.allowedAudio({...sc,stream_url:'https://unknown.example/track.mp3'}),false);
 assert.equal(p.allowedAudio({...good,catalogSource:'audius',signals:{catalog:true,plays:4900,likes:100}}),false);
 assert.equal(p.allowedAudio({...good,catalogSource:'audius',signals:{catalog:true,plays:5000,likes:100}}),true);
 assert.equal(p.sourceLabel({...good,catalogSource:'audius',signals:{catalog:true,verified:true}}),'Audius');
});
test('resolver cannot sneak MP3 sources behind a verified catalogue metadata row',async()=>{
 const {S,generateWave}=station({search:async()=>batch('Band'),resolve:async track=>({...track,...approved,provider:'hitmotop',stream_url:'https://rus.hitmotop.com/track/1'})});
 await generateWave(false);assert.equal(S.wave.length,0);
});

test('curated playlist seeds a fresh Wave, but owned track remains excluded',async()=>{
  const seed=catalog('Монетка','ЛСП',{recommendationSeed:'ЛСП'});
  const {S,wavePlan,generateWave,calls}=station({liked:[],library:[seed],search:async artist=>[seed,...batch(artist)]});
  assert.deepEqual(Array.from(wavePlan().queries),['ЛСП']);
  await generateWave(false);
  assert.ok(S.wave.length>=1);
  assert.ok(S.wave.every(t=>t.author==='ЛСП' && t.title!=='Монетка'));
  assert.ok(calls.filter(([n])=>n==='recommend_catalog').every(([,a])=>a.artist==='ЛСП'));
});
test('curated library weight is capped and likes remain strongest',()=>{
  const rows=Array.from({length:250},(_,i)=>({title:'Track '+i,author:'Imported Band',duration:180}));
  const liked={title:'Favourite',author:'Explicit Like',duration:180};
  const radio=engine({library:()=>rows,liked:()=>[liked]});
  const p=radio.taste();
  assert.ok(p.artists.get('Imported Band')<=1.6);
  assert.ok(p.artists.get('Explicit Like')>p.artists.get('Imported Band'));
  assert.equal(p.familiar.size,251);
});
const sparseTaste=()=>{
  const liked=[catalog('Монетка','ЛСП',{recommendationSeed:'ЛСП'})];
  const history=['ONDA ANDAR','Nirvana','Audius Artist'].map(author=>({t:catalog('Old song',author,{recommendationSeed:author}),at:now,seconds:50,listened:50}));
  return {liked,history,library:liked};
};
test('slow first three catalogues do not delay fourth artist on a sparse new device',async()=>{
  let release; const slow=new Promise(r=>release=r);
  const {S,wavePlan,generateWave,calls}=station({...sparseTaste(),search:async a=>a==='Audius Artist'?batch(a):slow});
  assert.deepEqual(Array.from(wavePlan().queries),['ЛСП','ONDA ANDAR','Nirvana','Audius Artist']);
  const work=generateWave(false);
  await new Promise(setImmediate);
  assert.equal(calls.filter(([n])=>n==='recommend_catalog').length,4);
  assert.ok(S.wave.length>0&&S.wave.every(t=>t.author==='Audius Artist'));
  release([]);
  await work;
});
test('first media probes are fair across taste artists rather than two slots per first seed',async()=>{
  let release;const slow=new Promise(r=>release=r);
  const {S,generateWave,calls}=station({...sparseTaste(),search:async a=>batch(a),resolve:async t=>{
    if(t.author!=='Audius Artist')await slow;
    return {...t,...approved};
  }});
  const work=generateWave(false);
  await new Promise(setImmediate);
  const first=calls.filter(([n])=>n==='resolve_recommendation').slice(0,4).map(([,a])=>a.track.author);
  assert.equal(new Set(first).size,4,JSON.stringify(first));
  assert.ok(S.wave.some(t=>t.author==='Audius Artist'));
  release();
  await work;
});
test('negative catalog cache is retryable after a bounded manual cooldown, not hammered',async()=>{
  let time=Date.now(), attempt=0;
  const {S,generateWave,calls}=station({clock:()=>time,search:async a=>++attempt===1?[]:batch(a)});
  await generateWave(false);
  assert.equal(S.wave.length,0);
  await generateWave(true);
  assert.equal(calls.filter(([n])=>n==='recommend_catalog').length,1);
  time+=6001;
  await generateWave(true);
  assert.ok(S.wave.length>0);
  assert.equal(calls.filter(([n])=>n==='recommend_catalog').length,2);
});
test('explicit refresh retries failed strict probes after cooldown without broad lookup',async()=>{
  let time=Date.now(), fails=true;
  const {S,generateWave,calls}=station({clock:()=>time,search:async a=>batch(a),resolve:async t=>fails?null:({...t,...approved})});
  await generateWave(false);
  assert.equal(S.wave.length,0);
  const count=calls.length;
  await generateWave(true);
  assert.equal(calls.length,count);
  time+=6001;fails=false;
  await generateWave(true);
  assert.ok(S.wave.length>0);
  assert.ok(calls.every(([name])=>name==='recommend_catalog'||name==='resolve_recommendation'));
});
test('refresh reaches untested recordings beyond a failed first page',async()=>{
  let time=Date.now();
  const {S,generateWave}=station({clock:()=>time,search:async a=>batch(a),
    resolve:async t=>t.title==='Track 12'?{...t,...approved}:null});
  await generateWave(false);
  assert.equal(S.wave.length,0);
  time+=6001;
  await generateWave(true);
  assert.deepEqual(Array.from(S.wave,t=>t.title),['Track 12']);
});
test('single artist can start while its first recording is still being checked',async()=>{
  let release;
  const slow=new Promise(r=>release=r);
  const {S,generateWave}=station({search:async a=>batch(a),resolve:async t=>
    t.title==='Track 0'?slow:{...t,...approved}});
  const work=generateWave(false);
  await new Promise(setImmediate);
  const started=S.wave.length>0;
  release(null);
  await work;
  assert.ok(started);
});
test('hung IPC is bounded and returns an honest empty station, with no arbitrary fallback',async()=>{
  const timers={setTimeout:(fn,ms)=>setTimeout(fn,Math.min(ms,20)),clearTimeout};
  const {S,generateWave,calls}=station({timers,search:()=>new Promise(()=>{})});
  const began=Date.now();
  await generateWave(false);
  assert.ok(Date.now()-began<1000);
  assert.equal(S.wave.length,0);
  assert.ok(calls.every(([name])=>name==='recommend_catalog'));
});
