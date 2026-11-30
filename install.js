/**
 * "Install the app" button, shared by the customer site and the admin screen.
 * Always visible (unless already running as an installed app):
 *  - when the browser offers its own install prompt (Chrome/Edge/Android), it opens it;
 *  - otherwise it shows short instructions for this device (iPhone, Android, computer).
 */
export function setupInstall(button, dialog) {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  if (standalone || !button) return;
  const ua = navigator.userAgent;
  const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /android/i.test(ua);
  const isEdge = /edg\//i.test(ua);
  let deferred = null;
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferred = e; });
  addEventListener("appinstalled", () => { button.hidden = true; });
  button.hidden = false;

  const steps = isIOS
    ? ["פותחים את האתר ב-<b>Safari</b>", "לוחצים על כפתור השיתוף <b>⬆️</b> בתחתית המסך", "בוחרים <b>\"הוספה למסך הבית\"</b> ואז <b>\"הוסף\"</b>"]
    : isAndroid
    ? ["לוחצים על <b>⋮</b> למעלה בפינה של Chrome", "בוחרים <b>\"הוספה למסך הבית\"</b> או <b>\"התקנת אפליקציה\"</b>", "לוחצים <b>\"התקנה\"</b>"]
    : isEdge
    ? ["לוחצים על <b>…</b> למעלה בפינה של Edge", "<b>אפליקציות</b> ← <b>\"התקנת אתר זה כאפליקציה\"</b>", "לוחצים <b>\"התקנה\"</b>"]
    : ["לוחצים על <b>⋮</b> למעלה בפינה של Chrome", "<b>\"העברה, שמירה ושיתוף\"</b> ← <b>\"התקנת הדף כאפליקציה\"</b>", "לוחצים <b>\"התקנה\"</b> (אם אין, בוחרים <b>\"יצירת קיצור דרך\"</b> ומסמנים <b>\"פתיחה כחלון\"</b>)"];

  button.addEventListener("click", async () => {
    if (deferred) {
      deferred.prompt();
      const choice = await deferred.userChoice.catch(() => null);
      deferred = null;
      if (choice?.outcome === "accepted") button.hidden = true;
      return;
    }
    if (!dialog?.showModal) return;
    const list = dialog.querySelector("ol");
    const title = dialog.querySelector("h3");
    if (title) title.textContent = isIOS ? "📲 התקנה באייפון" : isAndroid ? "📲 התקנה בטלפון" : "💻 התקנה במחשב";
    if (list) list.innerHTML = steps.map(s => `<li>${s}</li>`).join("");
    dialog.showModal();
  });
}

export function registerSW() {
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }
}
