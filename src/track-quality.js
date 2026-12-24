// @ts-check
'use strict';
/** @typedef {{plays?:number|null, likes?:number|null, verified?:boolean, catalog?:boolean}} QualitySignals */
/** @typedef {{title:string, author:string, duration?:number, source?:string, signals?:QualitySignals, playback_count?:number, play_count?:number, plays?:number, likes_count?:number, favorite_count?:number, likes?:number, popularity?:number, verified?:boolean, is_verified?:boolean, official?:boolean}} QualityTrack */

const PopularityScorer = (() => {
  /** @param {unknown} value */
  function count(value) {
    if (typeof value !== 'number' && !(typeof value==='string' && /^\d+$/.test(value))) return null;
    return Number.isFinite(Number(value)) ? Number(value) : null;
  }
  /** @param {QualityTrack} t */
  function score(t) {
    const m=t.signals;
    const plays=count(m?.plays ?? t.playback_count ?? t.play_count ?? t.plays);
    const likes=count(m?.likes ?? t.likes_count ?? t.favorite_count ?? t.likes);
    const rating=count(t.popularity);
    const verified=m?.verified===true || t.verified===true || t.is_verified===true;
    const catalog=m?.catalog===true || t.official===true ||
      /^(itunes|applemusic|spotify|yandex|zvuk|deezer)$/i.test(t.source || '');
    // Null means unknown. A reported zero is materially different.
    if ((plays!==null && plays<5000) || (likes!==null && likes<100) ||
        (rating!==null && (rating<20 || rating>100))) return -Infinity;
    if (!verified && !catalog && plays===null && likes===null && rating===null) return -Infinity;
    const reach=Math.min(4,Math.log10(1+(plays||0)/5000)+Math.log10(1+(likes||0)/100)*.5);
    const engagement=plays && likes ? Math.min(2,50*likes/plays) : 0;
    const penalty=verified || catalog ? 0 : t.source==='audius' ? 2 : t.source==='soundcloud' ? 1 : 0;
    return (catalog ? 8 : 0)+(verified ? 4 : 0)+reach+engagement+(rating||0)/25-penalty;
  }
  return {score};
})();

const TrackQualityFilter = (() => {
  // Tokenise Unicode punctuation first. JS \b does not recognise Cyrillic word boundaries.
  const banned=/(?:^| )(?:dj ?set|dj mix|live set|диджей сет|mega ?mix|non ?stop|mix ?202\d?|best of|top hits|топовые треки|новые хиты|лучшие релизы|сборник|подкаст|podcast|interview|интервью|\d+ ?(?:min|mins|minutes|мин|минут)|hour (?:mix|loop)|full (?:album|ep|concert|mixtape)|complete album|entire album|album in full|альбом целиком|(?:полный|весь) альбом|полный концерт|запись концерта|snippet|сниппет|teaser|тизер|karaoke|караоке|instrumental cover|ringtone|рингтон|continuous mix|compilation|микс без остановки|музыкальный сборник|radio show|радиошоу|audio ?book|аудиокниг[аи]|freestyle|фристайл|fan (?:mix|edit|remix)|sped up|slowed(?: reverb)?|nightcore|bass boosted|unofficial|reupload|leak|unreleased|looped|bootleg|mashup|fanmade|speed up|tiny desk|live from|live at|type beat|концертная запись)(?: |$)/u;
  const seo=/^(?:set .+ \d+(?: \d+)?|(?:best|top \d+) .+ 20\d\d(?: .*)?)$|(?:^| )set .+ \d+ \d+$/u;
  /** @param {string} s */
  const words=s=>s.normalize('NFKC').toLowerCase().replace(/[\u200b-\u200f\ufeff]/gu,'')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  /** @param {QualityTrack} t */
  function accepts(t) {
    if (!t || !Number.isFinite(t.duration) || Number(t.duration)<75 || Number(t.duration)>420 ||
        typeof t.title!=='string' || typeof t.author!=='string' || t.title.length>85) return false;
    const title=words(t.title), author=words(t.author);
    if (!title || !author || /^(?:unknown(?: artist)?|неизвестный исполнитель)$/u.test(author)) return false;
    if (banned.test(title) || banned.test(author) || seo.test(title) || seo.test(author)) return false;
    if (/[🔴🌍🏅🔥]/u.test(t.author) || /[/／]\s*(?:sigam|follow|subscribe|promo)/iu.test(t.author)) return false;
    if (/(?:^| )(?:hits|хиты|promo|reposts?|подпишись|sigam|follow|subscribe)(?: |$)|^user ?[0-9]{5,}$/u.test(author) ||
        /(?:https?:\/\/|www\.|t\.me\/|vk\.(?:com|ru)\/)/iu.test(t.title+' '+t.author)) return false;
    const upload=t.source==='soundcloud' || t.source==='audius';
    if (upload && !t.signals?.catalog && !t.official) {
      if (/(?:^| )(?:remix|ремикс|edit|cover|mix|кавер)(?: |$)/u.test(title)) return false;
      const prefix=t.title.match(/^(.+?)\s+[-–—]\s+/u);
      if (prefix && !words(prefix[1]).includes(author) && !author.includes(words(prefix[1]))) return false;
    }
    return Number.isFinite(PopularityScorer.score(t));
  }
  return {accepts};
})();

/** @template {QualityTrack} T
 * @param {T[]} rows
 * @param {(t:T)=>string} identity
 * @returns {T[]} Keep the strongest rendition, not whichever provider replied first. */
function filterQualityTracks(rows,identity) {
  /** @type {Map<string,{row:T,score:number}>} */
  const best=new Map();
  for (const row of rows) {
    if (!TrackQualityFilter.accepts(row)) continue;
    const key=identity(row), score=PopularityScorer.score(row);
    if (score>(best.get(key)?.score ?? -Infinity)) best.set(key,{row,score});
  }
  return [...best.values()].sort((a,b)=>b.score-a.score).map(x=>x.row);
}
