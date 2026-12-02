"use strict";

// Self-test fixture: it must fail. The helper forgot to declare `status`, a
// window property, so no-undef alone would let it read window.status.
(() => {
  function deliveryBadge(delivery) {
    return delivery.ok ? "ok" : status;
  }
  window.addEventListener("load", () => deliveryBadge({ok: false}));
})();
