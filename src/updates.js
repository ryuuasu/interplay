'use strict';
(() => {
  const dialog = $('releaseDialog'), install = $('releaseInstall'), close = $('releaseClose');
  const status = $('releaseStatus'), hint = $('releaseHint'), check = $('checkRelease');
  let history = [], pending, busy = false;
  const auto = $('autoUpdate');
  const autoRow = $('autoUpdateRow'), autoStatus = $('autoUpdateStatus');
  let androidRelease = '';
  const manualApk = document.createElement('button');
  manualApk.type = 'button';
  manualApk.className = 'pill';
  manualApk.hidden = true;
  manualApk.textContent = 'Скачать APK с GitHub';
  manualApk.onclick = () => openExternalLink(androidRelease);
  status.after(manualApk);
  window.interplayInstallError = message => {
    status.textContent = message;
    manualApk.hidden = !androidRelease;
    toast(message + '. Ссылка на APK в настройках', 'x');
  };
  autoRow.hidden = !(isAndroid || isWindows);
  auto.checked = store.str('interplay-auto-download', 'false') === 'true';
  auto.onchange = () => {
    store.setStr('interplay-auto-download', String(auto.checked));
    if (auto.checked) lookup(true);
  };

  function show(notes, update = false) {
    if (!notes.length || dialog.open || busy) return;
    const current = notes[0];
    $('releaseTitle').textContent = update ? 'Доступно обновление' : 'Что нового?';
    $('releaseBadge').textContent = 'INTERPLAY  ·  ' + current.version;
    const body = $('releaseNotes');
    renderNotes(body, notes);
    install.hidden = !update;
    close.textContent = update ? 'Позже' : 'Понятно';
    hint.textContent = '';
    if (update) {
      const ios = current.platform === 'ios';
      install.textContent = ios ? 'Скачать IPA' : current.ready ? 'Установить' : 'Обновить · ' + Math.ceil(current.size / 1048576) + ' МБ';
      hint.textContent = ios
        ? 'Сохраните IPA в «Файлы» и установите через SideStore с прежним Apple ID.'
        : current.platform === 'android' ? 'Подтвердите установку в Android.' : 'После загрузки плеер закроется и запустится установщик.';
      install.onclick = async () => {
        busy = true;
        install.disabled = true;
        close.textContent = 'Свернуть';
        hint.textContent = status.textContent = 'Загружаем и проверяем файл…';
        try {
          await invoke('install_update', { version: current.version, downloadOnly: false });
          if (ios) {
            hint.textContent = status.textContent = 'IPA проверен. Сохраните его в «Файлы» или откройте в SideStore.';
            install.textContent = 'Поделиться IPA';
          }
          if (current.platform === 'android') {
            androidRelease = 'https://github.com/ryuuasu/interplay-releases/releases/tag/v' + current.version + '-android';
            if (!window.AndroidMedia?.installUpdate) throw 'Системный установщик недоступен.';
            window.AndroidMedia.installUpdate();
            status.textContent = 'Подтвердите установку в Android.';
            dialog.close();
          }
        } catch (error) {
          hint.textContent = status.textContent = String(error);
          if (!dialog.open) toast(String(error), 'x');
        } finally {
          busy = false;
          close.textContent = 'Позже';
          install.disabled = false;
        }
      };
    }
    dialog.showModal();
    body.scrollTop = 0;
  }
  dialog.addEventListener('keydown', e => e.stopPropagation());
  close.onclick = () => dialog.close();
  dialog.onclose = () => {
    if (pending) {
      const next = pending;
      pending = null;
      show([next], true);
    }
  };

  async function lookup(manual) {
    if (check.disabled || busy) return;
    check.disabled = true;
    if (manual) {
      autoStatus.textContent = '';
      status.textContent = 'Проверяем обновления…';
    }
    try {
      const release = await invoke('check_update');
      autoStatus.textContent = '';
      status.textContent = release ? 'Доступна версия ' + release.version : '';
      if (!release) (autoRow.hidden ? status : autoStatus).textContent = 'Новых версий пока нет.';
      if (!release) return;
      if (auto.checked && release.platform !== 'ios') {
        status.textContent = 'Загружаем версию ' + release.version + '…';
        try {
          await invoke('install_update', { version: release.version, downloadOnly: true });
          release.ready = true;
          status.textContent = 'Версия ' + release.version + ' готова к установке.';
        } catch (error) {
          status.textContent = 'Автозагрузка не удалась. ' + String(error);
        }
      }
      if (dialog.open) pending = release;
      else if (manual || !document.querySelector('.modal:not([hidden])')) show([release], true);
    } catch (error) {
      if (manual) status.textContent = String(error);
    } finally { check.disabled = false; }
  }

  check.onclick = () => lookup(true);
  function renderNotes(body, notes) {
    body.replaceChildren();
    function add(parent, tag, text) {
      const node = document.createElement(tag);
      node.textContent = text;
      parent.append(node);
      return node;
    }
    for (const entry of notes) {
      if (notes.length > 1) add(body, 'strong', 'Версия ' + entry.version);
      for (const [title, items] of [['Новое', entry.features], ['Исправления', entry.fixes]]) {
        if (!items?.length) continue;
        add(body, 'h3', title);
        const list = add(body, 'ul', '');
        items.forEach(item => add(list, 'li', item));
      }
    }
  }
  const changes = $('showChanges'), inlineNotes = $('inlineNotes'), notesSlot = $('inlineNotesSlot');
  changes.setAttribute('aria-controls', notesSlot.id);
  changes.setAttribute('aria-expanded', 'false');
  changes.onclick = () => {
    const open = !notesSlot.classList.contains('is-open');
    if (open) renderNotes(inlineNotes, history.slice(0, 3));
    notesSlot.inert = !open;
    notesSlot.setAttribute('aria-hidden', String(!open));
    notesSlot.classList.toggle('is-open', open);
    changes.setAttribute('aria-expanded', String(open));
  };
  window.addEventListener('interplay-ready', async () => {
    const info = await appInfoReady;
    if (!info) return;
    history = info.notes || [];
    if (notesSlot.classList.contains('is-open')) renderNotes(inlineNotes, history.slice(0, 3));
    const key = 'interplay-last-release';
    const last = store.str(key, '');
    const index = history.findIndex(item => item.version === last);
    const unseen = history.slice(0, index < 0 ? 1 : index);
    if (unseen.some(item => item.announce)) show(unseen);
    store.setStr(key, info.version);
    lookup(false);
    let lastCheck = Date.now();
    const refresh = () => {
      if (document.hidden || Date.now() - lastCheck < 6 * 3600000 || busy || check.disabled) return;
      lastCheck = Date.now();
      lookup(false);
    };
    document.addEventListener('visibilitychange', refresh);
    setInterval(refresh, 30 * 60000);
  }, { once: true });
})();
