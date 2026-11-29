/**
 * RAPSONYX Native <dialog> Modal Helper (Modern Web Guidance Compliant)
 * - Uses native showModal() / close() with closedby="any"
 * - Adds pointerdown/pointerup outside-rect light dismiss ONLY when !('closedBy' in HTMLDialogElement.prototype)
 * - Adds lazy display-transition capability check & data-closing top-layer exit fallback for Firefox/Safari
 */

const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
let supportsDisplayTransition;

function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

export function bindDialogLightDismiss(dialogEl) {
  if (!dialogEl || dialogEl.__rapBoundDismiss) return;
  dialogEl.__rapBoundDismiss = true;

  dialogEl.addEventListener('cancel', (event) => {
    if (!supportsTopLayerExit()) {
      event.preventDefault();
      closeModalDialog(dialogEl);
    }
  });

  if (supportsClosedBy) return;

  let pressedOutside = false;
  dialogEl.addEventListener('pointerdown', (e) => {
    const rect = dialogEl.getBoundingClientRect();
    pressedOutside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
  });
  dialogEl.addEventListener('pointerup', (e) => {
    if (!pressedOutside) return;
    pressedOutside = false;
    const rect = dialogEl.getBoundingClientRect();
    const stillOutside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (stillOutside && dialogEl.open) {
      closeModalDialog(dialogEl);
    }
  });
}

export function openModalDialog(dialogEl) {
  if (!dialogEl) return;
  bindDialogLightDismiss(dialogEl);
  dialogEl.removeAttribute('data-closing');
  if (typeof dialogEl.showModal === 'function') {
    if (!dialogEl.open) dialogEl.showModal();
  } else {
    dialogEl.setAttribute('open', '');
  }
}

export async function closeModalDialog(dialogEl) {
  if (!dialogEl) return;
  if (typeof dialogEl.close === 'function') {
    if (!dialogEl.open) return;
    if (!supportsTopLayerExit()) {
      dialogEl.setAttribute('data-closing', '');
      const animations = typeof dialogEl.getAnimations === 'function' ? dialogEl.getAnimations({ subtree: true }) : [];
      if (animations.length > 0) {
        await Promise.race([
          Promise.allSettled(animations.map((a) => a.finished)),
          new Promise((r) => window.setTimeout(r, 400))
        ]);
      }
      if (!dialogEl.hasAttribute('data-closing')) return;
      dialogEl.removeAttribute('data-closing');
    }
    if (dialogEl.open) dialogEl.close();
  } else {
    dialogEl.removeAttribute('open');
  }
}
