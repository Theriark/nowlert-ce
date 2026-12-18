"use strict";

// Self-test fixture: it must fail. The helper forgot to declare `history`
// (a delivery history), so no-undef alone would let it read window.history.
(() => {
  function lastDelivery() {
    const recent = [];
    return recent[0] || history;
  }
  window.addEventListener("load", lastDelivery);
})();
