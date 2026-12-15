// Apply before first paint, even if the user's browser blocks storage.
(() => {
  const key = "mnemos-theme";
  const root = document.documentElement;
  let toggle;
  function apply(value) {
    const previous = root.dataset.theme;
    const dark = value !== "light";
    root.dataset.theme = dark ? "dark" : "light";
    if (toggle) {
      toggle.setAttribute("aria-pressed", String(dark));
      toggle.title = dark ? "Switch to light mode" : "Switch to dark mode";
      if (previous !== root.dataset.theme) window.dispatchEvent(new Event("themechange"));
    }
  }
  function restore() {
    try { apply(localStorage.getItem(key)); } catch { apply("dark"); }
  }
  restore();
  document.addEventListener("DOMContentLoaded", () => {
    toggle = document.getElementById("theme-toggle");
    apply(root.dataset.theme);
    toggle.addEventListener("click", () => {
      apply(root.dataset.theme === "dark" ? "light" : "dark");
      try { localStorage.setItem(key, root.dataset.theme); } catch { /* Session only. */ }
    });
  });
  window.addEventListener("storage", event => { if (event.key === key) apply(event.newValue); });
  window.addEventListener("pageshow", event => { if (event.persisted) restore(); });
})();
