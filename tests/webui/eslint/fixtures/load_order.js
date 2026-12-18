"use strict";

// Self-test fixture for the load-order check, which treats this file as
// loaded before app.js and qa_patch.js. t() runs while the script loads, so
// it is reported; qaSaveWorkspaceCache() only runs on the load event, after
// every script has loaded, so it is not.
(() => {
  const title = t("Routing");
  window.addEventListener("load", () => qaSaveWorkspaceCache(title));
})();
