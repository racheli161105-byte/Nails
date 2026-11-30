/**
 * "Install the app" button, shared by the customer site and the admin screen.
 * Android/desktop Chrome: the browser's own install prompt.
 * iPhone: Safari has no prompt, so we show how to add it to the home screen.
 */
export function setupInstall(button, dialog) {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone || !button) return;
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let deferred = null;
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; button.hidden = false; });
  addEventListener("appinstalled", () => { button.hidden = true; });
  if (isIOS) button.hidden = false;
  button.addEventListener("click", async () => {
    if (deferred) {
      deferred.prompt();
      await deferred.userChoice.catch(() => null);
      deferred = null;
      button.hidden = true;
    } else if (dialog?.showModal) {
      dialog.showModal();
    }
  });
}

export function registerSW() {
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
}
