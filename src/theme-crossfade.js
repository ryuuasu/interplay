/* Invoked only by settings, not by startup or theme previews. */
(() => {
  'use strict';
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let timer = 0;
  const enabled = () => !reduced.matches && !document.hidden &&
    (typeof motionEnabled !== 'function' || motionEnabled());
  function stopThemeMotion() {
    clearTimeout(timer);
    timer = 0;
    root.classList.remove('theme-crossfade');
  }
  window.transitionInterplayTheme = (commit, animate = true) => {
    if (!enabled()) {
      stopThemeMotion();
    } else if (animate) {
      root.classList.add('theme-crossfade');
      clearTimeout(timer);
      timer = setTimeout(stopThemeMotion, 420);
    }
    // CSS continues from the currently displayed palette when the target changes.
    commit();
  };
  const cancelWhenDisabled = () => { if (!enabled()) stopThemeMotion(); };
  reduced.addEventListener?.('change', cancelWhenDisabled);
  document.addEventListener('visibilitychange', cancelWhenDisabled);
  document.addEventListener('interplay-motion', cancelWhenDisabled);
})();
