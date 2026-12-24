/*!
 * INTERPLAY · donate — окно «Поддержать»
 * Блоки: Donation Alerts (ссылка на страницу доната) и СБП/карта (QR-код для перевода).
 *
 * КАК УКАЗАТЬ СВОИ РЕКВИЗИТЫ (2 способа):
 *   1. Заполните поля прямо в приложении: они сохранятся на устройстве автоматически.
 *   2. Либо впишите их ниже в объект SUPPORT — тогда поля будут уже заполнены.
 *
 * Для генерации QR в Rust-части нужна зависимость: в Cargo.toml добавьте строку
 *      qrcode = "0.14"
 * Без неё окно всё равно откроется, но QR не сгенерируется (покажутся реквизиты текстом).
 */
(function () {
  'use strict';

  /* ═══ ВАШИ РЕКВИЗИТЫ (можно оставить пустым и вписать в приложении) ═══ */
  var SUPPORT = {
    // Ссылка на вашу страницу Donation Alerts, например 'https://www.donationalerts.com/r/vash_nik'
    donationalertsUrl: '',
    // Готовая ссылка СБП из приложения вашего банка (вида https://qr.nspk.ru/...).
    // Если задана — QR кодирует её. Если пусто — QR собирается из реквизитов карты ниже.
    sbpUrl: '',
    card: {
      name: '',   // ФИО получателя, как на карте: 'ИВАНОВ ИВАН'
      number: '', // Номер карты: '2200 1234 5678 9012'
      bank: ''    // Название банка: 'Сбербанк'
    }
  };
  /* ═══════════════════════════════════════════════════════════════════ */

  var LS_KEY = 'interplay-support';

  function invoke(cmd, args) {
    if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
      return window.__TAURI__.core.invoke(cmd, args);
    }
    return Promise.reject(new Error('Tauri API недоступен'));
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function ic(name) { return '<svg class="ic"><use href="#i-' + name + '"/></svg>'; }

  function toast(text, icon) {
    if (window.__INTERPLAY_TOAST__) { window.__INTERPLAY_TOAST__(text, icon || 'check'); return; }
    var host = document.getElementById('toastHost');
    if (!host) return;
    var t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = ic(icon || 'check') + '<span>' + esc(text) + '</span>';
    host.appendChild(t);
    setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 320); }, 2600);
  }

  function copyText(text, okText) {
    var done = function () { toast(okText || 'Скопировано в буфер обмена', 'copy'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { legacy(); });
    } else { legacy(); }
    function legacy() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { toast('Не удалось скопировать', 'x'); }
      ta.remove();
    }
  }

  /* Настройки: захардкоженные SUPPORT + то, что ввёл пользователь (localStorage) */
  function loadSettings() {
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
    return {
      donationalertsUrl: (typeof SUPPORT.donationalertsUrl === 'string' && SUPPORT.donationalertsUrl.trim()) || saved.donationalertsUrl || '',
      sbpUrl: (typeof SUPPORT.sbpUrl === 'string' && SUPPORT.sbpUrl.trim()) || saved.sbpUrl || '',
      card: {
        name: (SUPPORT.card && SUPPORT.card.name) || (saved.card && saved.card.name) || '',
        number: (SUPPORT.card && SUPPORT.card.number) || (saved.card && saved.card.number) || '',
        bank: (SUPPORT.card && SUPPORT.card.bank) || (saved.card && saved.card.bank) || ''
      }
    };
  }

  function saveSettings(s) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(s)); } catch (e) { /* квота */ }
  }

  /* Данные для QR: готовая ссылка СБП или ГОСТ Р 56042-2014 (ST00012) по реквизитам карты */
  function qrPayload(s) {
    if (s.sbpUrl) return s.sbpUrl.trim();
    var num = (s.card.number || '').replace(/[\s-]/g, '');
    if (!s.card.name.trim() || !num) return '';
    var parts = ['ST00012'];
    parts.push('Name=' + s.card.name.trim());
    parts.push('PersonalAcc=' + num);
    if (s.card.bank.trim()) parts.push('BankName=' + s.card.bank.trim());
    return parts.join('|');
  }

  var modal = null, qrBox = null, qrStatus = null, lastPayload = '';

  function close() { if (modal) modal.remove(); modal = null; }

  function renderQr(payload) {
    lastPayload = payload;
    qrStatus.textContent = 'Генерируем QR…';
    qrBox.innerHTML = '';
    invoke('generate_qr', { payload: payload })
      .then(function (svg) {
        qrStatus.textContent = 'Наведите камеру банковского приложения';
        qrBox.innerHTML = svg;
      })
      .catch(function () {
        qrStatus.textContent = 'QR недоступен: добавьте зависимость qrcode = "0.14" в Cargo.toml. Реквизиты можно скопировать кнопкой ниже.';
      });
  }

  function rebuildQr() {
    var s = readForm();
    var payload = qrPayload(s);
    if (!payload) {
      qrBox.innerHTML = '';
      qrStatus.textContent = 'Впишите ФИО и номер карты (или задайте ссылку СБП) — QR появится автоматически.';
      return;
    }
    renderQr(payload);
  }

  /* Читаем форму из полей модального окна и запоминаем */
  var F = {};
  function readForm() {
    var s = loadSettings();
    s.donationalertsUrl = (F.da && F.da.value.trim()) || s.donationalertsUrl;
    s.sbpUrl = (F.sbp && F.sbp.value.trim()) || s.sbpUrl;
    s.card = {
      name: F.name ? F.name.value.trim() : s.card.name,
      number: F.num ? F.num.value.trim() : s.card.number,
      bank: F.bank ? F.bank.value.trim() : s.card.bank
    };
    saveSettings(s);
    return s;
  }

  function field(id, label, value, placeholder, inputMode) {
    return '<label class="don-field" for="' + id + '"><span>' + label + '</span>' +
      '<input type="text" id="' + id + '" class="field" value="' + esc(value) + '" placeholder="' + esc(placeholder || '') + '"' +
      (inputMode ? ' inputmode="' + inputMode + '"' : '') + ' autocomplete="off" spellcheck="false" /></label>';
  }

  function open() {
    if (modal) { close(); return; }
    var s = loadSettings();

    modal = document.createElement('div');
    modal.className = 'modal';
    modal.id = 'donModal';
    modal.innerHTML =
      '<div class="modal-card wide don-card">' +
      '  <div class="modal-head">' +
      '    <div class="modal-title">Поддержать проект</div>' +
      '    <button type="button" class="round-btn" id="donClose" aria-label="Закрыть">' + ic('x') + '</button>' +
      '  </div>' +
      '  <div class="don-grid">' +

      /* ── Блок 1: Donation Alerts ── */
      '    <section class="don-block">' +
      '      <div class="don-block-head"><span class="don-ico da">' + ic('coin') + '</span><div><b>Donation Alerts</b><small>Один раз или подписка, с сообщением на экране</small></div></div>' +
         field('donDa', 'Ссылка на страницу доната', s.donationalertsUrl, 'https://www.donationalerts.com/r/…') +
      '      <div class="don-actions">' +
      '        <button type="button" class="btn primary" id="donOpenDa">' + ic('link') + 'Открыть Donation Alerts</button>' +
      '      </div>' +
      '    </section>' +

      /* ── Блок 2: СБП / карта ── */
      '    <section class="don-block">' +
      '      <div class="don-block-head"><span class="don-ico sbp">' + ic('square') + '</span><div><b>СБП / перевод на карту</b><small>QR для банковского приложения</small></div></div>' +
      '      <div class="don-qr-row">' +
      '        <div class="don-qr-box" id="donQrBox"></div>' +
      '        <div class="don-qr-side">' +
      '          <div class="don-qr-status" id="donQrStatus"></div>' +
               field('donSbp', 'Или ссылка СБП (qr.nspk.ru/…)', s.sbpUrl, 'https://qr.nspk.ru/…') +
               field('donName', 'ФИО получателя', s.card.name, 'ИВАНОВ ИВАН') +
               field('donNum', 'Номер карты', s.card.number, '2200 0000 0000 0000', 'numeric') +
               field('donBank', 'Банк', s.card.bank, 'Сбербанк') +
      '          <div class="don-actions">' +
      '            <button type="button" class="btn" id="donCopy">' + ic('copy') + 'Скопировать реквизиты</button>' +
      '          </div>' +
      '        </div>' +
      '      </div>' +
      '    </section>' +
      '  </div>' +
      '</div>';

    document.body.appendChild(modal);

    F.da = modal.querySelector('#donDa');
    F.sbp = modal.querySelector('#donSbp');
    F.name = modal.querySelector('#donName');
    F.num = modal.querySelector('#donNum');
    F.bank = modal.querySelector('#donBank');
    qrBox = modal.querySelector('#donQrBox');
    qrStatus = modal.querySelector('#donQrStatus');

    modal.addEventListener('mousedown', function (e) { if (e.target === modal) close(); });
    modal.querySelector('#donClose').onclick = close;

    modal.querySelector('#donOpenDa').onclick = function () {
      var s2 = readForm();
      var url = s2.donationalertsUrl || 'https://www.donationalerts.com';
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      window.open(url, '_blank');
    };

    modal.querySelector('#donCopy').onclick = function () {
      var s2 = readForm();
      var lines = [];
      if (s2.card.name) lines.push('Получатель: ' + s2.card.name);
      if (s2.card.number) lines.push('Карта: ' + s2.card.number);
      if (s2.card.bank) lines.push('Банк: ' + s2.card.bank);
      if (s2.sbpUrl) lines.push('СБП: ' + s2.sbpUrl);
      if (!lines.length) { toast('Сначала впишите реквизиты', 'x'); return; }
      copyText(lines.join('\n'), 'Реквизиты скопированы');
    };

    /* QR пересобирается при любом изменении реквизитов */
    [F.sbp, F.name, F.num, F.bank].forEach(function (inp) {
      var t = 0;
      inp.addEventListener('input', function () {
        clearTimeout(t);
        t = setTimeout(rebuildQr, 350);
      });
    });

    rebuildQr();
  }

  window.__INTERPLAY_DONATE__ = { open: open, close: close };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () {});
})();
