"use strict";

// Self-test fixture: it must fail. The helper forgot to declare `location`
// (a destination's location), so no-undef alone would let it read
// window.location.
(() => {
  function destinationLabel(destination) {
    return `${destination.name} (${location})`;
  }
  window.addEventListener("load", () => destinationLabel({name: "Ops"}));
})();
