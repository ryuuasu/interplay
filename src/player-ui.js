export function initPlayerSwipeClose(sheetEl, onClose) {
  if (!sheetEl) return () => {};

  let startY = null;
  let startTime = 0;
  let currentDeltaY = 0;
  let isDragging = false;

  const setVisuals = (deltaY) => {
    const clamped = Math.max(0, deltaY);
    const progress = Math.min(1, clamped / 420);
    sheetEl.style.setProperty("--player-drag-y", `${clamped}px`);
    sheetEl.style.setProperty("--player-drag-opacity", `${1 - progress * 0.45}`);
  };

  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.buttons !== 1) return;
    if (e.target.closest("button, input, [data-no-swipe]")) return;

    startY = e.clientY;
    startTime = performance.now();
    currentDeltaY = 0;
    isDragging = true;

    sheetEl.classList.remove("is-animating");
    sheetEl.classList.add("is-dragging");
    sheetEl.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!isDragging || startY === null) return;
    currentDeltaY = e.clientY - startY;
    setVisuals(currentDeltaY);
  };

  const finishGesture = () => {
    if (!isDragging) return;
    isDragging = false;
    sheetEl.classList.remove("is-dragging");
    sheetEl.classList.add("is-animating");

    const elapsed = Math.max(1, performance.now() - startTime);
    const velocity = currentDeltaY / elapsed;
    const shouldClose = currentDeltaY > 140 || (currentDeltaY > 50 && velocity > 0.65);

    if (shouldClose) {
      const targetY = Math.max(window.innerHeight || 800, currentDeltaY + 120);
      sheetEl.style.setProperty("--player-drag-y", `${targetY}px`);
      sheetEl.style.setProperty("--player-drag-opacity", "0");

      window.setTimeout(() => {
        sheetEl.classList.remove("is-animating");
        sheetEl.style.setProperty("--player-drag-y", "0px");
        sheetEl.style.setProperty("--player-drag-opacity", "1");
        if (typeof onClose === "function") onClose();
      }, 280);
    } else {
      sheetEl.style.setProperty("--player-drag-y", "0px");
      sheetEl.style.setProperty("--player-drag-opacity", "1");

      window.setTimeout(() => {
        sheetEl.classList.remove("is-animating");
      }, 320);
    }

    startY = null;
    currentDeltaY = 0;
  };

  sheetEl.addEventListener("pointerdown", onPointerDown);
  sheetEl.addEventListener("pointermove", onPointerMove);
  sheetEl.addEventListener("pointerup", finishGesture);
  sheetEl.addEventListener("pointercancel", finishGesture);

  return () => {
    sheetEl.removeEventListener("pointerdown", onPointerDown);
    sheetEl.removeEventListener("pointermove", onPointerMove);
    sheetEl.removeEventListener("pointerup", finishGesture);
    sheetEl.removeEventListener("pointercancel", finishGesture);
  };
}

export function syncVinylSpinState(discEl, isPlaying) {
  if (!discEl) return;
  discEl.classList.toggle("is-playing", Boolean(isPlaying));
}