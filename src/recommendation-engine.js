// @ts-check
/** @typedef {{title:string, author:string, duration?:number, genre?:string, tags?:string[], source?:string, stream_url?:string, localId?:string}} RadioTrack */
/** @typedef {{t:RadioTrack, at:number, seconds:number, listened?:number}} Listen */
/** @typedef {{key:string, artist:string, at:number}} Skip */
/** @typedef {{track:RadioTrack, related:boolean, contextual:boolean, trending?:boolean, quality?:number, jitter:number}} Candidate */
/** @typedef {{id:(t:RadioTrack)=>string, artist:(s:string)=>string, genres:(t:RadioTrack)=>string[], history:Listen[], skips:Skip[], liked:()=>RadioTrack[], library:()=>RadioTrack[], now?:()=>number}} RadioInput */

// Strict recommendation-only policy. Manual search and user libraries do not use it.
const RecommendationPolicy = (() => {
  const version = 9;
  const trusted = new Set(['yandex','itunes','spotify','zvuk','applemusic','soundcloud','audius']);
  const BLOCKED_WAVE_SOURCES = new Set(['hitmotop','muzofond','mp3party','open','mp3']);
  const approvedAudio = new Set(['soundcloud','audius']);
  const strict = track => !!(track?.catalogSource && track?.recommendationEvidence);
  function catalogTrusted(track) {
    const catalog=String(track?.catalogSource||'').trim().toLowerCase(), signals=track?.signals;
    return trusted.has(catalog) && signals?.catalog===true && (!approvedAudio.has(catalog) || signals.verified===true || (Number(signals.plays)>=5000 && Number(signals.likes)>=100));
  }
  function allowedAudio(track) {
    if (!strict(track) || track.verifiedWave!==true || !catalogTrusted(track)) return false;
    const source=String(track.source||'').trim().toLowerCase(),provider=String(track.provider||'').trim().toLowerCase();
    if (BLOCKED_WAVE_SOURCES.has(source) || BLOCKED_WAVE_SOURCES.has(provider) || !approvedAudio.has(source) || (provider && provider!==source)) return false;
    // Never use an inherited MP3 fallback/alternative, even behind a verified catalogue badge.
    if (track.fallback_query || (track.alternatives?.length||0)>0) return false;
    const url=String(track.stream_url||'');
    return source==='soundcloud'
      ? /^sc_api:https:\/\/api-v2\.soundcloud\.com\/media\/soundcloud:tracks:\d+\/[A-Za-z0-9_-]+\/stream\/(?:hls|progressive)(?:\?[^#\s]*)?$/u.test(url)
      : /^https:\/\/api\.audius\.co\/v1\/tracks\/[A-Za-z0-9]+\/stream\?app_name=INTERPLAY$/u.test(url);
  }
  function sourceLabel(track) {
    if (!allowedAudio(track)) return '';
    const catalog={yandex:'Яндекс Музыка',itunes:'iTunes',spotify:'Spotify',zvuk:'Звук',applemusic:'Apple Music',soundcloud:'SoundCloud',audius:'Audius'}[track.catalogSource.toLowerCase()];
    const audio=track.source.toLowerCase()==='soundcloud'?'SoundCloud':'Audius';
    return catalog && catalog!==audio ? catalog+' · '+audio : audio;
  }
  const key = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/ё/g,'е')
    .replace(/['’ʼ]/gu,'').replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim();
  const credits = value => [...new Set([String(value ?? ''),...String(value ?? '').split(/\s+(?:feat(?:uring)?\.?|ft\.?)\s+/iu)].map(s=>s.trim()).filter(Boolean))];
  const likedNames = tracks => new Set(tracks.filter(t=>!allowedScript(t.author)).map(t=>key(t.author)).filter(Boolean));
  function matchesArtist(author,names) { return credits(author).some(name=>names.has(key(name))); }
  function allowedScript(value) {
    const text=String(value ?? '').normalize('NFC');
    // Vietnamese-exclusive horns and stacked tonal letters; European accents remain valid.
    if (/(?:^|\s)(?:bài hát|tình yêu|ca khúc|anh yêu em|em yêu anh|chào mừng)(?:\s|$)/iu.test(text)) return false;
    if (/[\u01A0\u01A1\u01AF\u01B0\u1EA0-\u1EF9\u031B\u0E00-\u0E7F\u0600-\u06FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/u.test(text)) return false;
    for (const c of text) {
      if (/\p{L}/u.test(c)) { if (!/[\p{Script_Extensions=Latin}\p{Script_Extensions=Cyrillic}]/u.test(c)) return false; }
      else if (!/[\p{M}\p{P}\p{Sc}\s0-9+×=]/u.test(c)) return false;
    }
    return true;
  }
  const spam=/(?:^| )(?:sped up|speed up|slowed(?: reverb)?|nightcore|bass boosted|8d audio|remix 202\d?|dj set|megamix|mega mix|snippet|тизер|караоке|karaoke|instrumental|инструментал|type beat|free beat|beat only|бит без вокала)(?: |$)/u;
  function clean(track, exceptions=new Set()) {
    if (!track?.title || !track?.author || /^(?:unknown(?: artist)?|неизвестный(?: исполнитель)?)$/u.test(key(track.author))) return false;
    if ((!allowedScript(track.title) || !allowedScript(track.author)) && !exceptions.has(key(track.author))) return false;
    const title=key(track.title), description=key(track.description || track.desc || '');
    if (spam.test(title) || spam.test(description)) return false;
    if (/(?:^| )prod(?:uced)?(?: |$)/u.test(title+' '+description) &&
      /(?:^| )(?:beat|beats|no vocals|backing track|бит)(?: |$)/u.test(title+' '+description)) return false;
    return true;
  }
  function proven(track,artists,exceptions) {
    if (!clean(track,exceptions) || !catalogTrusted(track)) return false;
    if (!artists.has(key(track.recommendationSeed))) return false;
    // Catalog verified exact artist/official credits; only an explicit catalog relationship can admit a different artist.
    return track.recommendationEvidence === 'artist' && (matchesArtist(track.author,artists) ||
      (Array.isArray(track.catalogCredits) && track.catalogCredits.some(name=>artists.has(key(name)))));
  }
  function catalogPeers(track, original, exceptions) {
    if (!allowedAudio(track) || !proven(track,original,exceptions)) return [];
    const explicit=credits(track.author);
    // Never infer an artist from a comma or ampersand in a group name. The
    // published feature credit, or structured provider credit, is evidence.
    const names=Array.isArray(track.catalogCredits) && track.catalogCredits.length ? track.catalogCredits : explicit.length>1 ? explicit.slice(1) : [];
    return names.filter(name=>!original.has(key(name)) && allowedScript(name));
  }
  return {version,key,credits,likedNames,matchesArtist,allowedScript,clean,proven,catalogPeers,strict,allowedAudio,sourceLabel};
})();

/** @param {RadioInput} input */
function createRadioEngine(input) {
  const {id, genres, history, skips, now = Date.now} = input;
  const week = 7 * 86400000;
  const session = new Set();
  /** @type {string[]} */
  const lastArtists = [];
  /** @type {Map<string,number>} */
  const playedAt = new Map();
  for (const e of history) if (e.t && now()-e.at < week) playedAt.set(id(e.t), e.at);
  /** @param {RadioTrack} t */
  const artist = t => input.artist((t.author || '').split(/,|\s+(?:feat\.?|ft\.?)\s+/i)[0]);
  /** @type {Record<string, RegExp>} */
  const moods = {
    energy:/dance|edm|phonk|rock|workout|energetic|бодр|танц|драйв|фонк/i,
    calm:/chill|ambient|lo.?fi|acoustic|relax|спокой|акуст/i,
    sad:/sad|melanchol|груст|печаль|тоск/i,
    focus:/instrumental|study|focus|ambient|lo.?fi|jazzhop|инструментал/i,
    love:/love|romantic|любов|романти/i, night:/night|synthwave|ночн/i
  };
  /** @param {RadioTrack} t @param {string} mood */
  function matches(t,mood) {
    return moods[mood]?.test([t.genre,...(t.tags || []),t.title].join(' ')) || false;
  }
  /** @param {RadioTrack} t */
  function heard(t) {
    const key = id(t);
    return session.has(key) || now() - (playedAt.get(key) ?? -Infinity) < week;
  }
  /** @param {RadioTrack} t */
  function play(t) {
    session.add(id(t));
    lastArtists.push(artist(t));
    if (lastArtists.length > 2) lastArtists.shift();
    invalidate();
  }
  /** @param {RadioTrack} t */
  function third(t) {
    return lastArtists.length === 2 && !!lastArtists[0] &&
      lastArtists[0] === lastArtists[1] && artist(t) === lastArtists[0];
  }
  // Aggregate at most once per batch of provider responses. No second copy of history on disk.
  function profile() {
    /** @returns {Map<string,number>} */
    const weights = () => new Map();
    const tracks = weights(), artists = weights(), names = new Map(), styles = weights();
    const familiar = new Set(), likes = new Set(), plays = new Map(), seedTracks = new Map();
    const time = now(), slot = Math.floor(new Date(time).getHours()/6);
    /** @param {Map<string,number>} map @param {string} k @param {number} n */
    function add(map,k,n) { if (k) map.set(k,(map.get(k)||0)+n); }
    /** @param {RadioTrack} t @param {number} weight */
    function signal(t,weight) {
      const k = id(t), a = artist(t);
      familiar.add(k);
      add(tracks,k,weight);
      add(artists,a,weight);
      if (a && t.author) { names.set(a,t.author); seedTracks.set(k,t); }
      for (const g of genres(t)) add(styles,g,weight);
    }
    const library = input.library();
    for (const t of library) familiar.add(id(t));
    for (const t of input.liked()) { likes.add(id(t)); signal(t,5); }
    // A user-added playlist is a weak but deliberate taste signal, especially
    // on a fresh device. Cap its influence per artist so one huge playlist
    // cannot drown out actual likes or meaningful listening.
    const curated = new Map(), curatedTracks = new Set();
    for (const t of library) {
      if (curatedTracks.size>=80) break;
      const k = id(t), a = artist(t);
      if (!a || likes.has(k) || curatedTracks.has(k) || (curated.get(a)||0)>=2) continue;
      curatedTracks.add(k);
      add(curated,a,1);
      signal(t,.8);
    }
    for (const e of history) {
      if (!e.t) continue;
      const k = id(e.t);
      familiar.add(k);
      const seconds = e.listened ?? e.seconds;
      if (seconds < Math.min(30, Math.max(12,(e.t.duration || 120)*.22)) || time-e.at>90*86400000) continue;
      const complete = e.t.duration && seconds > .8*e.t.duration;
      const repeat = plays.has(k);
      add(plays,k,1);
      const context = Math.floor(new Date(e.at).getHours()/6) === slot ? 1.25 : 1;
      signal(e.t, ((complete ? 3 : .5)+(repeat ? 2 : 0))*context*Math.exp(-Math.max(0,time-e.at)/(4*week)));
    }
    for (const skip of skips) if (time-skip.at < week)
      add(artists,artist({title:'',author:skip.artist}),-4);
    const seeds = [...artists].filter(([a,n])=>n>0 && names.has(a))
      .sort((a,b)=>b[1]-a[1]).map(([a])=>names.get(a));
    return {tracks, artists, styles, familiar, likes, seeds, seedTracks:[...seedTracks.values()], library, time};
  }
  /** @type {ReturnType<typeof profile> | undefined} */
  let memo;
  function invalidate() { memo = undefined; }
  function taste() {
    if (!memo || now()-memo.time > 60000) memo = profile();
    return memo;
  }
  /** @param {Candidate[]} candidates @param {RadioTrack[]} prefix @param {number} count
   * @param {string} mode @param {string} mood */
  function choose(candidates,prefix,count,mode,mood) {
    const p = taste();
    /** @type {Map<string,{t:RadioTrack,a:string,known:boolean,score:number}>} */
    const pool = new Map();
    for (const {track:t,related,contextual,trending,quality=0,jitter} of candidates) {
      const key = id(t), a = artist(t), known = p.familiar.has(key);
      if (heard(t) || (mode === 'new' && known)) continue;
      const vibe = matches(t,mood);
      if (moods[mood] && !contextual && !vibe) continue;
      const affinity = Math.max(0,...genres(t).map(g=>p.styles.get(g)||0));
      const score = jitter + quality*(mode==='popular' ? 1.4 : .85) + 3*Number(related) + 4*Number(vibe) + Math.min(3,affinity*.35)
        + Math.max(-8,Math.min(4,(p.artists.get(a)||0)*.6)) + Math.min(9,p.tracks.get(key)||0)
        + (mode==='favorites' && p.likes.has(key) ? 8 : 0)
        + (mode==='popular' && contextual ? (trending ? 9 : 4) : 0);
      if ((pool.get(key)?.score ?? -Infinity) < score) pool.set(key,{t,a,known,score});
    }
    const tail = prefix.slice(-8), result = [];
    const ratio = mode==='new' ? 0 : mode==='favorites' ? .85 : mode==='popular' ? .15 : .4;
    // Carry the quota across partial network responses instead of rounding every small batch.
    const window = prefix.slice(-20);
    let knownCount = window.filter(t=>p.familiar.has(id(t))).length;
    while (result.length < count && pool.size) {
      const preferKnown = knownCount < Math.round((window.length+result.length+1)*ratio);
      const recent = tail.map(artist);
      const artistCount = new Map(), sourceCount = new Map();
      for (const a of recent) artistCount.set(a,(artistCount.get(a)||0)+1);
      for (const t of tail) sourceCount.set(t.source,(sourceCount.get(t.source)||0)+1);
      let best, highest = -Infinity;
      const alternatives = new Set([...pool.values()].map(row=>row.a)).size > 1;
      for (const [k,row] of pool) {
        const {a,t,known} = row;
        if (alternatives && a && a===recent.at(-1) && a===recent.at(-2)) continue;
        if (alternatives && result.length===1 && a && a===recent.at(-1) && a===lastArtists.at(-1)) continue;
        if (alternatives && !result.length && third(t)) continue;
        const score = row.score + (known===preferKnown ? 48 : 0)
          - (a===recent.at(-1) ? 12 : 0) - 4*(artistCount.get(a)||0)
          - .35*(sourceCount.get(t.source)||0);
        if (score>highest) { best=k; highest=score; }
      }
      if (best===undefined) break;
      const row = pool.get(best);
      if (!row) break;
      pool.delete(best);
      result.push(row.t);
      knownCount += Number(row.known);
      tail.push(row.t);
      if (tail.length>8) tail.shift();
    }
    return result;
  }
  return {taste, invalidate, play, heard, third, choose, matches,
    clearHistory() { playedAt.clear(); session.clear(); lastArtists.length=0; invalidate(); }};
}

