// Read displayed playlist metadata only. Don't follow sign-in walls or other origins.
(() => {
  if (location.origin !== 'https://vk.ru' || !location.pathname.startsWith('/music/playlist/')) return null;
  const get = (parent, name) => parent.querySelector('[data-testid="' + name + '"]');
  const text = node => node?.textContent.replace(/\s+/g, ' ').trim() || '';
  const pick = (node, id, alternative) => text(get(node, id) || node.querySelector(alternative)).slice(0,512);
  const page = get(document, 'MusicPlaylistPage');
  if (!page) return null;
  const list = get(page, 'MusicPlaylistPage_Tracks');
  if (!list) return null;
  const totalNode = get(list, 'musicplayliststatistics-count') || get(page, 'musicplayliststatistics-count');
  const n = Number(text(totalNode).replace(/\D/g, ''));
  const count = Number.isSafeInteger(n) && n > 0 ? n : null;
  const rows = [...list.querySelectorAll('[data-testid="MusicTrackRow"], .audio_row, .audio_item')].filter(row =>
    !row.parentElement?.closest('[data-testid="MusicTrackRow"], .audio_row, .audio_item'));
  if (!rows.length) return null;
  let state = window.__interplayVkReader;
  if (!state || state.path !== location.pathname) {
    state = window.__interplayVkReader = {
      path:location.pathname, page, entries:new Map(), last:'', moreSince:0, moreSize:-1, nextScroll:0,
    };
  }
  const occurrences = new Map();
  for (const row of rows) {
    const title = pick(row,'MusicTrackRow_Title','.audio_row__title_inner, .audio_item__title, [class*="AudioRow__title"], .audio_row__title');
    if (!title) continue;
    const author = pick(row,'MusicTrackRow_Authors','.audio_row__performers, .audio_item__artist, [class*="AudioRow__artist"]');
    const time = pick(row,'MusicTrackRow_Duration','.audio_row__duration, .audio_item__duration, [class*="AudioRow__duration"]');
    const duration = /^\d{1,3}(?::[0-5]\d){1,2}$/.test(time) ? time.split(':').reduce((n,x)=>60*n+Number(x),0) : 0;
    const img = row.querySelector('img');
    const background = row.querySelector('[style*="background-image"]')?.style.backgroundImage;
    const cover = [img?.getAttribute('data-src'), img?.currentSrc, img?.src,
      background?.match(/url\(["']?(https:\/\/[^"')]+)["']?\)/)?.[1]]
      .find(url => url?.startsWith('https://') && url.length <= 2048) || null;
    const position = row.getAttribute('aria-posinset');
    const id = row.getAttribute('data-audio-id') || row.getAttribute('data-track-id');
    const identity = position && /^\d+$/.test(position) ? 'pos:'+position
      : id ? 'id:'+id : JSON.stringify([title,author,duration]);
    const occurrence = (occurrences.get(identity) || 0) + 1;
    occurrences.set(identity, occurrence);
    const key = identity + '#' + occurrence;
    const prev = state.entries.get(key);
    if (!prev) state.entries.set(key,{title,author,duration,cover});
    else if ((!prev.cover && cover) || (!prev.author && author) || (!prev.duration && duration)) {
      state.last = '';
      state.entries.set(key,{title,author:author || prev.author,duration:duration || prev.duration,cover:cover || prev.cover});
    }
  }
  if (!state.entries.size) return null;
  const length = state.entries.size;
  const complete = count !== null && length >= count;
  if (!complete) {
    const now = performance.now();
    const more = [...list.querySelectorAll('button, [role=button]')]
      .find(el => /^(Показать все|Показать ещё|Показать еще|Show all|Show more)$/i.test(text(el)));
    if (more && state.moreSize !== length && now >= state.moreSince) {
      state.moreSize = length;
      state.moreSince = now + 650;
      more.click();
    }
    if (now >= state.nextScroll) {
      state.nextScroll = now + 340;
      rows.at(-1)?.scrollIntoView?.({block:'end'});
      // VK triggers the next batch below the last row, not on the row itself.
      const root = document.scrollingElement;
      if (root && root.scrollHeight - root.clientHeight - root.scrollTop <= root.clientHeight) {
        root.scrollTop = root.scrollHeight;
      }
    }
  }
  const signature = [count,length,complete].join(':');
  if (state.last === signature) return null;
  state.last = signature;
  return {album_title:text(get(page,'MusicPlaylistPage_Title')) || 'VK Музыка', tracks:[...state.entries.values()], expected:count, complete};
})()
