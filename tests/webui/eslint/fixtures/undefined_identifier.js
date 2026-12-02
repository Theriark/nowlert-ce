"use strict";

// Self-test fixture for the WebUI no-undef check: it must fail. It uses a
// shared WebUI global (t, declared by app.js) correctly and reads one name
// nobody declares, the way routing_flow.js did in round 10.
(() => {
  function render(target) {
    target.textContent = t("Routing");
    return routeFlowLegend;
  }
  window.addEventListener("load", () => render(document.body));
})();
