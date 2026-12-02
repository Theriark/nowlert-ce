"use strict";

// Self-test fixture: it must fail. Inline comments cannot declare a name or
// switch a rule off in the WebUI scripts.
/* global routeFlowLegend */
(() => {
  function legend() {
    // eslint-disable-next-line no-undef
    return routeFlowLegend;
  }
  window.addEventListener("load", legend);
})();
