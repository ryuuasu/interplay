'use strict';
// Tauri catalogue adapter and rolling queue. Player bindings are resolved on demand.
const waveDiscoverySeeds = ['Кино', 'The Weeknd', 'Баста', 'Billie Eilish', 'Скриптонит',
  'Dua Lipa', 'Zivert', 'Post Malone', 'Tame Impala', 'Моя Мишель', 'Drake', 'ЛСП'];
const radioTarget = 18;
let waveCacheScope = '';
function waveArtistName(value) {
  return queryKey(String(value ?? '').normalize('NFKC'))
    .replace(/['’ʼ]/gu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
}
function artistMatchesWave(author, artists) {
  if (artists.has(waveArtistName(author))) return true;
  return String(author ?? '').split(/\s*[,;&]\s*|\s+(?:feat(?:uring)?\.?|ft\.?|with|x|и)\s+/iu)
    .some(name => artists.has(waveArtistName(name)));
}
function waveGenres(track) {
  const text = waveArtistName([track?.genre, ...(Array.isArray(track?.tags) ? track.tags : [])].filter(Boolean).join(' '));
  const families = [];
  for (const [name, pattern] of Object.entries({
    'hip hop': /(?:^| )(?:hip hop|rap|рэп|хип хоп|trap|drill|cloud rap)(?: |$)/u,
    'phonk': /(?:^| )(?:phonk|фонк)(?: |$)/u,
    'pop': /(?:^| )(?:pop|поп|synthpop|electropop)(?: |$)/u,
    'r&b soul': /(?:^| )(?:r b|rnb|soul|neo soul)(?: |$)/u,
    'electronic dance': /(?:^| )(?:electronic|edm|house|techno|dance|trance|dnb|drum and bass|dubstep)(?: |$)/u,
    'rock': /(?:^| )(?:rock|рок|punk|metal|grunge)(?: |$)/u,
    'indie': /(?:^| )(?:indie|alternative|инди)(?: |$)/u,
    'lofi chill': /(?:^| )(?:lofi|lo fi|chillhop|ambient|chill)(?: |$)/u,
    'jazz': /(?:^| )jazz(?: |$)/u,
  })) if (pattern.test(text)) families.push(name);
  return families;
}
// Purge only generated recommendations from older engines; user history/likes stay intact.
for (const name of ['wave-preview','studio-daily']) {
  try { const saved=JSON.parse(localStorage.getItem(name)); if (saved && saved.catalog!==RecommendationPolicy.version) localStorage.removeItem(name); } catch {}
}
function recommendationExceptions() { return RecommendationPolicy.likedNames(S.liked); }
function availableForWave(track,exceptions=recommendationExceptions()) {
  return RecommendationPolicy.clean(track,exceptions) && TrackQualityFilter.accepts(track) && window.studio?.allowed(track) !== false;
}
function strictPlanArtists(names, exceptions=recommendationExceptions()) {
  const unique = new Map();
  for (const name of names) for (const credit of RecommendationPolicy.credits(name)) {
    const key=RecommendationPolicy.key(credit);
    if (key && (RecommendationPolicy.allowedScript(credit) || exceptions.has(key)) && !unique.has(key)) unique.set(key,credit);
  }
  return [...unique.values()].slice(0,20);
}
function wavePlan(moodOverride) {
  const options = window.studio.radioOptions();
  const mode = moodOverride ? 'mix' : options.mode;
  const mood = moodOverride || options.mood;
  const profile = window.studio.radio.taste();
  const exceptions = recommendationExceptions();
  const ranked = new Set(profile.seeds.map(RecommendationPolicy.key));
  const taste = [...S.liked,...profile.seedTracks.filter(t=>ranked.has(RecommendationPolicy.key(t.author)))]
    .filter(t=>window.studio.allowed(t) && RecommendationPolicy.clean(t,exceptions));
  const names = strictPlanArtists([...profile.seeds.filter(name=>taste.some(t=>RecommendationPolicy.key(t.author)===RecommendationPolicy.key(name))),...taste.map(t=>t.author)],exceptions);
  const artists = new Set(names.map(RecommendationPolicy.key));
  const queries = names.slice(0,4), reserve=names.slice(4);
  return {mood,mode,queries,reserve,artists,rootArtists:new Set(artists),peerQueries:[],exceptions,seedTracks:taste,
    scope:JSON.stringify([RecommendationPolicy.version,mood,mode,[...artists].sort()])};
}
function extendCatalogPeers(plan,rows) {
  const added=[];
  for(const name of rows.flatMap(t=>RecommendationPolicy.catalogPeers(t,plan.rootArtists,plan.exceptions))) {
    if(plan.peerQueries.length>=2) break;
    const key=RecommendationPolicy.key(name);
    if(plan.artists.has(key))continue;
    plan.artists.add(key);plan.peerQueries.push(name);added.push(name);
  }
  return added;
}
function strictWaveCandidate(track,plan) {
  return RecommendationPolicy.allowedAudio(track) && RecommendationPolicy.proven(track,plan.artists,plan.exceptions) && availableForWave(track,plan.exceptions);
}
let waveOwned = null, waveOwnershipQueued = false;
function waveIdentity(track) {
  function normalized(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
      .replace(/[\s([{\-–—]+(?:feat(?:uring)?|ft)\.?(?:[\s:]+).*/u, '')
      .replace(/['’ʼ]/gu, '')
      .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
  }
  const artist = normalized(track.author);
  let title = String(track.title ?? '');
  const prefix = title.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
  if (prefix && artist && normalized(prefix[1]) === artist) title = prefix[2];
  const song = normalized(title);
  return artist && song ? JSON.stringify([artist, song]) : '';
}
const radioIds = new WeakMap();
function radioId(t) {
  const cached = radioIds.get(t);
  if (cached && cached.author===t.author && cached.title===t.title) return cached.id;
  const id = waveIdentity(t) || keyOf(t);
  radioIds.set(t,{author:t.author,title:t.title,id});
  return id;
}
function waveOwnedKeys() {
  if (waveOwned) return waveOwned;
  const exact = new Set(), normalized = new Set();
  function add(track) {
    if (!track) return;
    exact.add(keyOf(track));
    const identity = waveIdentity(track);
    if (identity) normalized.add(identity);
  }
  S.liked.forEach(add);
  for (const list of S.playlists) list.tracks?.forEach(add);
  savedFiles.forEach(entry => add(entry.track));
  return waveOwned = { exact, normalized };
}
function isWaveOwned(track, keys = waveOwnedKeys()) {
  return keys.exact.has(keyOf(track)) || keys.normalized.has(waveIdentity(track));
}
function updatePersonalWave(next) {
  // Replace only queue references. The active stream and its playback token stay intact.
  if (S.personalWaveQueue && S.track && S.queue[S.qi] && keyOf(S.queue[S.qi]) === keyOf(S.track)) {
    const index = next.findIndex(track => keyOf(track) === keyOf(S.track));
    if (index >= 0) { S.queue = next; S.qi = index; }
    else {
      const remaining = new Set(S.queue.slice(S.qi + 1).map(keyOf));
      const position = Math.max(0, next.findIndex(track => remaining.has(keyOf(track))));
      // Preserve the playhead even when its row has just been excluded.
      S.queue = [...next.slice(0, position), S.track, ...next.slice(position)];
      S.qi = position;
    }
  }
  S.wave = next;
  window.waveScreen?.sync();
}
function waveLibraryChanged() {
  waveOwned = null;
  window.studio?.radio.invalidate();
  if (waveOwnershipQueued || !S.wave.length && !waveRun && S.nav!=='wave') return;
  waveOwnershipQueued = true;
  queueMicrotask(() => {
    waveOwnershipQueued = false;
    const freshPlan=wavePlan();
    const plan=waveRun?.plan.scope===freshPlan.scope ? waveRun.plan : freshPlan;
    extendCatalogPeers(plan,S.wave);
    const next=S.wave.filter(t=>t===S.track || (strictWaveCandidate(t,plan) && !isWaveOwned(t))); 
    if (waveRun?.plan.scope!==freshPlan.scope && (waveRun || S.nav==='wave' && freshPlan.artists.size)) {
      waveRun=null;waveCacheScope=plan.scope;waveUpdated=0;
      $('btnRefreshWave').removeAttribute('aria-busy');
      updatePersonalWave(next);
      if (S.nav==='wave' && !S.dailyMode || S.personalWaveQueue) void generateWave(false);
      return;
    }
    if (next.length === S.wave.length) return;
    updatePersonalWave(next);
    if (!next.length) waveUpdated = 0;
    if (next.length) persistWaveRows(); else localStorage.removeItem('wave-preview');
    if (S.nav === 'wave' && !S.dailyMode) paintCatalog();
  });
}

// Prefer playable catalog entries over download pages and preview-only metadata.
function playableVersion(track) {
  if (RecommendationPolicy.strict(track)) return RecommendationPolicy.allowedAudio(track) ? track : null;
  if (savedFiles.has(keyOf(track))) return track;
  const urls = [track.stream_url, ...(track.alternatives || [])].filter(Boolean);
  const primary = urls.find(u => directStream({stream_url:u})) || urls.find(u => u.startsWith('sc_api:'));
  if (!primary) return track.verifiedWave && audioLink(track.stream_url) ? track : null;
  if (primary === track.stream_url) return track;
  return {...track, source:primary.startsWith('sc_api:') ? 'soundcloud' : track.source, stream_url:primary, alternatives:urls.filter(u => u !== primary)};
}
const waveFailures = new Map();
let waveRun = null, waveUpdated = 0, wavePrefetchToken = -1;
const wavePageSize = 8, waveVisibleLimit = 90, waveCacheLimit = 60;
const waveAutoRefillEnabled = () => store.json('studio-options', {}).endless !== 'off';
const radioRequests = new Map(), radioRelated = new Map();
async function radioFetch(run, seed, receive) {
  const related = seed.startsWith('related:') || seed===':trending';
  const key = routeVersion + ':' + queryKey(seed);
  // A fast sequence of chip clicks should not start a provider fan-out per tap.
  while (radioRequests.size >= 4 && !radioRequests.has(key)) {
    await Promise.race(radioRequests.values());
    if (run && waveRun!==run) return [];
  }
  const cached = radioRelated.get(key);
  if (cached && Date.now()<cached.until && window.studio.cache()) return cached.rows;
  if (radioRequests.has(key)) return radioRequests.get(key);
  const task = related
    ? (seed===':trending' ? invoke('trending_audius_tracks') : invoke('related_audius_tracks',{streamUrl:seed.slice(8)}))
    : catalogSearch(seed,true,receive);
  const pending = task.catch(()=>[]).then(result=>{
    const rows = Array.isArray(result) ? (related ? filterQualityTracks(result,radioId) : result) : [];
    if ((related || !rows.length) && window.studio.cache()) {
      radioRelated.set(key,{rows,until:Date.now()+(rows.length ? 300000 : 15000)});
      if (radioRelated.size>24) radioRelated.delete(radioRelated.keys().next().value);
    }
    return rows;
  }).finally(()=>radioRequests.delete(key));
  radioRequests.set(key,pending);
  return pending;
}
const strictCatalogRequests = new Map(), strictCatalogCache = new Map();
const strictProbeRetry = 45000, strictManualRetry = 6000;
// Native discovery/resolve are separately bounded. If IPC stalls, the UI
// releases its own request and does not leave a busy state or slot forever.
function boundedWaveResult(promise,timeout,fallback) {
  let timer;
  return Promise.race([Promise.resolve(promise),new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),Math.max(1,timeout));})])
    .finally(()=>clearTimeout(timer));
}
let strictResolveCount=0;
const strictResolveWaiters=[];
async function strictResolve(track,current=()=>true) {
  // Bound simultaneous media probing even if multiple seed catalogs arrive at once.
  if (strictResolveCount>=4) await new Promise(resolve=>strictResolveWaiters.push(resolve));
  else strictResolveCount++;
  try {
    if (!current()) return null;
    return await boundedWaveResult(invoke('resolve_recommendation',{track}),6500,null);
  }
  catch { return null; }
  finally { if (strictResolveWaiters.length) strictResolveWaiters.shift()(); else strictResolveCount--; }
}
async function strictCatalogFetch(run,artist,plan,receive=()=>{}) {
  const key=routeVersion+':'+RecommendationPolicy.key(artist);
  const token=run?.roundToken, deadline=run?.deadline ?? Infinity;
  const current=()=>!run || (waveRun===run && run.roundToken===token && Date.now()<deadline);
  const retry=run?.manual ? strictManualRetry : strictProbeRetry;
  if (!current()) return [];
  let entry=strictCatalogCache.get(key);
  if (!entry || entry.until<Date.now()) {
    let pending=strictCatalogRequests.get(key);
    if (!pending) {
      pending=boundedWaveResult(invoke('recommend_catalog',{artist,title:null}),7000,[]).catch(()=>[]).then(result=>{
        const rows=Array.isArray(result)?result:[];
        // An empty discovery can be a transient provider/network failure.
        // Never lock a fresh user out of a second attempt for three minutes.
        const value={rows,resolved:new Map(),attempted:new Map(),until:Date.now()+(rows.length ? 180000 : strictManualRetry)};
        if (strictCatalogCache.size>=24) strictCatalogCache.delete(strictCatalogCache.keys().next().value);
        strictCatalogCache.set(key,value);return value;
      }).finally(()=>strictCatalogRequests.delete(key));
      strictCatalogRequests.set(key,pending);
    }
    entry=await pending;
  }
  if (!current()) return [];
  const valid=entry.rows.filter(t=>RecommendationPolicy.proven(t,plan.artists,plan.exceptions) && TrackQualityFilter.accepts(t) &&
    (!plan.excludeIds || !plan.excludeIds.has(radioId(t))) && (!plan.discover || !window.studio.radio.heard(t)) && (!plan.discover || !isWaveOwned(t)));
  const existing=[...entry.resolved.values()].filter(t=>strictWaveCandidate(t,plan));
  if (existing.length) receive(existing);
  // A refresh after the retry delay must not keep probing the same unavailable
  // first page. Prefer untouched recordings, then retry the oldest failures.
  const lastProbe=t=>entry.attempted.get(radioId(t)) ?? -Infinity;
  const pendingRows=valid.filter(t=>!entry.resolved.has(radioId(t)) && lastProbe(t)<Date.now()-retry);
  if (run) pendingRows.sort((a,b)=>lastProbe(a)-lastProbe(b));
  const candidates=pendingRows.slice(0,4);
  let complete=existing.slice();
  // Deliver each finished verified result promptly, never enqueue catalog-only rows.
  let cursor=0;
  const worker=async()=>{ while(cursor<candidates.length) { const t=candidates[cursor++];
    if (!current()) return;
    const id=radioId(t), attempted=Date.now();
    if (entry.resolved.has(id) || (entry.attempted.has(id) && entry.attempted.get(id)>attempted-retry)) continue;
    entry.attempted.set(id,attempted);
    const item=await strictResolve(t,current);
    if (!item && !current() && entry.attempted.get(id)===attempted) entry.attempted.delete(id);
    if (!item || radioId(item)!==id || RecommendationPolicy.key(item.author)!==RecommendationPolicy.key(t.author) || !strictWaveCandidate(item,plan)) continue;
    if (entry !== strictCatalogCache.get(key)) continue;
    entry.resolved.set(id,item); complete.push(item);
    if (current()) receive(complete.slice());
  }};
  // Split the four native slots across the initial artists. A lone artist
  // shouldn't wait for a stalled first recording before trying the next one.
  const workers=run?.initial ? Math.max(1,Math.floor(4/plan.queries.length)) : 2;
  await Promise.all(Array.from({length:Math.min(workers,candidates.length)},worker));
  return complete;
}
function resetWave() {
  waveRun = null;
  waveUpdated = 0;
  waveCacheScope = '';
  wavePrefetchToken = -1;
  updatePersonalWave(isCurrentWave() ? [S.track] : []);
  $('btnRefreshWave').removeAttribute('aria-busy');
  localStorage.removeItem('wave-preview');
}
function newWaveRun(plan,manual=false) {
  return {
    plan, batches:new Map(), order:new Map(), tried:new Set(),
    shown:new Set(S.wave.map(radioId)),
    seeds:[...plan.queries,...plan.peerQueries,...plan.reserve],
    loading:null, blockedUntil:0, dry:0, roundToken:0, manual
  };
}
function expandSeeds(run) {
  // Revisit only original taste artists with additional unprobed catalog rows.
  if (run.rounds>=3) return;
  run.rounds=(run.rounds||0)+1;
  run.seeds=[...run.plan.queries,...run.plan.peerQueries,...run.plan.reserve].filter(name=>{
    const item=strictCatalogCache.get(routeVersion+':'+RecommendationPolicy.key(name));
    return !item || item.until<Date.now() || item.rows.some(t=>RecommendationPolicy.proven(t,run.plan.artists,run.plan.exceptions) && !item.resolved.has(radioId(t)) && (!item.attempted.has(radioId(t)) || item.attempted.get(radioId(t))<Date.now()-(run.manual ? strictManualRetry : strictProbeRetry)));
  });
}
function appendWaveRows(run,target) {
  if (waveRun!==run || musicOffline() || S.wave.length>=target) return 0;
  const {plan} = run, candidates = [], radio = window.studio.radio;
  function collect(item,related,contextual,trending=false) {
    const identity = radioId(item);
    if (run.shown.has(identity) || radio.heard(item) || waveFailures.get(keyOf(item))>Date.now()) return;
    const track = playableVersion(item);
    if (!track || !strictWaveCandidate(track,plan) || isWaveOwned(track)) return;
    if (!run.order.has(identity)) {
      if (run.order.size>=1500) run.order.delete(run.order.keys().next().value);
      run.order.set(identity,Math.random());
    }
    candidates.push({track,related,contextual,trending,quality:PopularityScorer.score(track),jitter:run.order.get(identity)});
  }
  for (const [seed,rows] of run.batches) {
    for (const item of rows) collect(item,item.recommendationEvidence==='related',true,false);
  }
  const picks = radio.choose(candidates,S.wave,target-S.wave.length,plan.mode,plan.mood);
  if (!picks.length) return 0;
  for (const t of picks) run.shown.add(radioId(t));
  updatePersonalWave([...S.wave,...picks]);
  if (S.nav==='wave' && !S.dailyMode) paintCatalog();
  return picks.length;
}
function persistWaveRows() {
  waveUpdated = Date.now();
  store.setJson('wave-preview',{catalog:RecommendationPolicy.version,scope:waveCacheScope,tracks:S.wave.slice(0,waveCacheLimit),time:waveUpdated});
}
function loadWaveRound(run,target,initial=false) {
  if (run.loading) return run.loading;
  if (run!==waveRun || musicOffline() || Date.now()<run.blockedUntil) return Promise.resolve(false);
  $('btnRefreshWave').setAttribute('aria-busy','true');
  const base = S.wave.length;
  run.initial=initial;run.deadline=Date.now()+14000;run.rounds=0;
  const token=++run.roundToken, deadline=run.deadline;
  const current=()=>waveRun===run && run.roundToken===token && Date.now()<deadline && !musicOffline();
  run.loading = (async()=>{
    async function fetchSeed(q) {
      run.tried.add(q);
      const receive = list=>{
        if (!current() || !Array.isArray(list) || !list.length) return;
        run.batches.set(q,list.slice(0,80));
        const peers=extendCatalogPeers(run.plan,list);
        run.seeds.unshift(...peers);
        if (run.batches.size>12) run.batches.delete(run.batches.keys().next().value);
        if (initial && S.wave.length < 3) appendWaveRows(run,3);
      };
      receive(await strictCatalogFetch(run,q,{...run.plan,discover:true},receive));
    }
    if (!initial && run.batches.size) appendWaveRows(run,target);
    // Launch all four strongest artists immediately, then use an available
    // slot for a reserve or verified collaborator without waiting for a slow
    // catalog. Each seed gets at most two passes, and the total work is bounded.
    const active=new Set(), tried=new Map(), limit=initial?8:5;
    let spent=0;
    function nextSeed() {
      if (spent>=limit || !current() || S.wave.length>=target) return '';
      const take=()=>{
        while (run.seeds.length) {
          const q=run.seeds.shift(), k=RecommendationPolicy.key(q);
          if (!k || active.has(k) || (tried.get(k)||0)>=2) continue;
          active.add(k);tried.set(k,(tried.get(k)||0)+1);spent++;
          return q;
        }
        return '';
      };
      let q=take();
      // Let the last outstanding worker revisit additional exact catalog rows
      // if no other seed is left, including the single-artist case.
      if (!q && !active.size) { expandSeeds(run); q=take(); }
      return q;
    }
    async function worker() {
      let q;
      while ((q=nextSeed())) {
        try { await fetchSeed(q); } finally { active.delete(RecommendationPolicy.key(q)); }
        if (!current()) return;
        if (!initial) appendWaveRows(run,target);
        if (initial ? S.wave.length>=Math.min(target,base+3) : S.wave.length-base>=5) break;
      }
    }
    await boundedWaveResult(Promise.allSettled(Array.from({length:initial?4:3},worker)),Math.max(1,deadline-Date.now()),null);
    if (waveRun!==run || musicOffline()) return false;
    // Invalidate all late callbacks before the next refill starts. Verified
    // rows already obtained can still be appended from this round's batches.
    run.roundToken++;
    appendWaveRows(run,target);
    const grew = S.wave.length>base;
    if (grew) {
      run.dry=0;
      persistWaveRows();
      if (!base) warmStream(S.wave[0]);
    } else {
      run.blockedUntil=Date.now()+Math.min(60000,strictManualRetry*2**Math.min(4,run.dry++));
      if (run.dry<=3 && S.personalWaveQueue) wavePrefetchToken=-1;
    }
    if (S.nav==='wave' && !S.dailyMode && !S.wave.length) renderList(true);
    return grew;
  })().finally(()=>{
    run.loading=null;
    if (run===waveRun) {
      $('btnRefreshWave').removeAttribute('aria-busy');
      run.manual=false;
      window.waveScreen?.sync();
      if (musicOffline() && S.nav==='wave' && !S.dailyMode) renderList(true);
    }
  });
  return run.loading;
}
function radioFeedback(track) {
  // A quick skip changes only the pending part; leave previous/next navigation intact.
  if (!S.personalWaveQueue || S.shuffle || S.queue!==S.wave || !waveRun) return;
  const first = S.qi+1, author = waveArtistName(track.author);
  if (!author || waveArtistName(S.wave[first]?.author)!==author) return;
  const next = S.wave.slice();
  for (let i=first+1; i<next.length; i++) {
    if (!radioNext(next[i]) || waveArtistName(next[i].author)===author) continue;
    // Rotate within the tail only when both new boundaries preserve diversity.
    const moved = next.slice();
    moved.splice(first,0,...moved.splice(i,1));
    const artists = moved.slice(first-1,i+3).map(t=>waveArtistName(t.author));
    if (artists.some((name,j)=>j>=2 && name && name===artists[j-1] && name===artists[j-2])) continue;
    updatePersonalWave(moved);
    if (S.nav==='wave' && !S.dailyMode) paintCatalog();
    return;
  }
}
function requestMoreWave(forPlayback=false) {
  const run = waveRun;
  if (!run || musicOffline()) return Promise.resolve(false);
  if (run.loading) return run.loading;
  if (forPlayback && S.personalWaveQueue && S.wave.length+wavePageSize> waveVisibleLimit) {
    if (S.shuffle) updatePersonalWave(S.wave.filter(t=>keyOf(t)===keyOf(S.track) || !window.studio.radio.heard(t)));
    else if (S.qi>24) updatePersonalWave(S.wave.slice(S.qi-12));
    if (S.nav==='wave' && !S.dailyMode) paintCatalog();
  }
  if (S.wave.length>=waveVisibleLimit) return Promise.resolve(false);
  return loadWaveRound(run,Math.min(waveVisibleLimit,S.wave.length+wavePageSize));
}
async function generateWave(force) {
  if (musicOffline() && !await checkMusicRoute()) {
    resetWave();
    if (S.nav==='wave' && !S.dailyMode) renderList();
    return;
  }
  const freshPlan=wavePlan();
  const plan=!force && waveRun?.plan.scope===freshPlan.scope ? waveRun.plan : freshPlan;
  if (force && S.wave.length>1) resetWave();
  if (waveCacheScope && waveCacheScope!==plan.scope) resetWave();
  waveCacheScope=plan.scope;
  const radio=window.studio.radio;
  const eligible=t=>t && strictWaveCandidate(t,plan) && !isWaveOwned(t) && !radio.heard(t) &&
    !(waveFailures.get(keyOf(t))>Date.now()) && (plan.mode!=='new' || !radio.taste().familiar.has(radioId(t)));
  if (!S.personalWaveQueue) updatePersonalWave(S.wave.filter(eligible));
  if (!S.wave.length && !force) {
    const saved=store.json('wave-preview',null);
    if (saved?.catalog===RecommendationPolicy.version && saved.scope===plan.scope && Array.isArray(saved.tracks) && Date.now()-saved.time<1200000) {
      extendCatalogPeers(plan,saved.tracks);
      updatePersonalWave(saved.tracks.slice(0,waveCacheLimit).map(playableVersion).filter(eligible));
      if (S.wave.length) waveUpdated=saved.time;
    }
  }
  if (!plan.artists.size) {
    if (!S.personalWaveQueue) updatePersonalWave([]);
    renderList(true); window.waveScreen?.sync(); return;
  }
  if (waveRun?.loading) {
    if (S.nav==='wave' && !S.dailyMode) {
      if (S.wave.length) renderList(true);
      else setLoading('Подбираем волну…');
    }
    return waveRun.loading;
  }
  if (force && waveRun?.plan.scope===plan.scope && !S.wave.length && Date.now()<waveRun.blockedUntil) {
    window.waveScreen?.sync();
    return false;
  }
  if (!waveRun || force) waveRun=newWaveRun(plan,Boolean(force));
  if (S.nav==='wave' && !S.dailyMode) {
    syncWaveButton();
    if (S.wave.length) renderList(true);
    else setLoading('Подбираем волну…');
  }
  if (S.wave.length<radioTarget) return loadWaveRound(waveRun,radioTarget,true);
  if (!force && Date.now()-waveUpdated<120000) return;
  return requestMoreWave();
}
