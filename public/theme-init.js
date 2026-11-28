(function () {
  try {
    var stored = localStorage.getItem("zerodisk:color-scheme");
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute("content", stored === "light" || stored === "dark" ? stored : "light dark");
    }
  } catch (_) {
    // Ignore storage access errors in restricted contexts.
  }
})();
