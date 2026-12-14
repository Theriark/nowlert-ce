// ESLint no-undef for the WebUI scripts (CI "Validate CE").
//
// index.html and src/webui/service.py load every src/webui/*.js as a classic
// script, so each file is linted as its own script scope (sourceType
// "script"). A name a file uses must be declared in that file, be a browser
// global, or be listed below. The regex scan of tests/webui/test_defined_globals.mjs
// misses plain identifiers that are not called; this check does not.
//
// Classic scripts share their top-level function, const, let and class
// declarations. SHARED_GLOBALS lists, per declaring file, exactly the
// top-level names another WebUI script uses. self_test.mjs proves the list
// is complete and minimal and that every name is still declared at the top
// level of the file it is listed under, so removing a helper cannot hide
// behind this list.
//
// To extend it: when a script starts using a top-level name of another
// script, ESLint reports "'<name>' is not defined". Add the name under the
// file that declares it, then run (see CONTRIBUTING.md):
//   npm ci --prefix tests/webui/eslint --ignore-scripts --no-audit --no-fund
//   tests/webui/eslint/node_modules/.bin/eslint --config tests/webui/eslint/eslint.config.mjs "src/webui/*.js"
//   node --test tests/webui/eslint/self_test.mjs
// Never add a name no WebUI script declares; fix the code instead.
//
// self_test.mjs also checks the load order (index.html, then the scripts
// src/webui/service.py adds): a shared name used while a script loads must
// come from a script loaded before it. See CONTRIBUTING.md for its limit.
import globals from "globals";

// Declaring file -> top-level names other WebUI scripts use.
export const SHARED_GLOBALS = {
  "app.js": `
    actionButton API APIError applyLanguage applyWebhookTransportToPayload auditActionLabel auditActorLabel auditDetailShown
    AUDIT_ACTOR_DETAIL_KEYS AUDIT_SETTINGS_RESOURCE_LABELS AUDIT_VALUE_LABELS INTEGRATION_SETTING_LABELS KNOWN_SOURCE_NAMES MAILBOX_ERROR_MESSAGES auditCodeMessage auditDetailItems auditDetailLabel loadAuditSummary auditResourceLabel auditResourceTitle badge byId capitalize cardSampleEvent enumValueLabels formatNumber formatPercent
    clearError closeProfileMenu collectFields combinedFlowState confirmAction countText tPlural deliveryDestinationName deliveryErrorSearchQuery deliveryErrorText deliveryEventTitle
    destinationDefinition destinationFlowLabels destinationFlowState ERROR_CODE_MESSAGES destinationTestDetail destinationTestResult element empty ensureFormFieldIdentity expireSession englishMonthAbbreviation filterSummaryLabel
    diagnosticsPreviewSection flowSignal formatBytes formatTime friendlyName healthCheckActionButton healthCheckName healthDetailParts healthDetailTexts I18N_CATALOGUE
    inputFlowState inputLabel integrationBySource integrationSettingSummary isAdmin labelSearchQuery loadWorkspace
    mobileDestinationValidationMessage navigate openDestination openPreview openToken
    OUTPUT_ICONS OUTPUT_NAMES outputIcon outputTypeName ownResource pageLanguageMatches prepareMobileDestinationPayload
    refreshDestinationState relativeTime reloadInLanguage renderAll renderAudit renderBackupOverview
    renderDashboard renderDeliveries renderDestinationFields renderDestinations renderFlow
    renderHealthChecks renderIntegrationSettings renderPreferences renderTokens
    renderUpdates renderUsers request requireReauthentication resourceAction resourceErrorMessage
    routeFilterValuesForSource routeFlowState routeSourceDescriptor runPreview sampleEvent
    saveDestination sendDestinationSave serverText setSidebarCollapsed setUiText showApp
    showError showValidationError SOURCE_CATEGORIES sourceCategory sourceIcon sourceInputType
    sourceIsActive sourceName state t tHtml toast toastDestinationSave translatable uiDetailParts uiErrorMessage
    updateMobileDestinationSaveAvailability userDataText VIEW_TITLES webhookPreviewNotes
  `,
  "dashboard.js": `
    routeAssignmentEnsureDestinationPicker routeAssignmentRenderOptions routeAssignmentSelection
  `,
  "destination_routes.js": `
    destinationRouteSourcesForItem routeDisplayName routeOwnerLabel
  `,
  "qa_patch.js": `
    qaAuditPage qaAuditPagination qaDeliveryPagination qaLoadAuditPage qaLoadDeliveryPage
    qaSaveWorkspaceCache
  `
};

// Names no WebUI script declares, with the reason each one is safe.
export const EXTERNAL_GLOBALS = {
  // destination_routes.js exports its pure helpers for the Node tests behind
  // `typeof module !== "undefined"`; browsers never reach module.exports.
  module: "readonly",
};

// Window properties with everyday names (the confusing-browser-globals list).
// globals.browser defines them, so a missing local called status, history or
// event would silently read window.status, window.history or window.event.
// A WebUI script that means the browser property writes window.<name>.
export const CONFUSING_BROWSER_GLOBALS = `
  addEventListener blur close closed confirm defaultStatus defaultstatus event external find focus
  frameElement frames history innerHeight innerWidth length location locationbar menubar moveBy moveTo name onblur
  onerror onfocus onload onresize onunload open opener opera outerHeight outerWidth pageXOffset
  pageYOffset parent print removeEventListener resizeBy resizeTo screen screenLeft screenTop screenX
  screenY scroll scrollbars scrollBy scrollTo scrollX scrollY self status statusbar stop toolbar top
`.split(/\s+/).filter(Boolean);

export const WEBUI_FILES = ["src/webui/*.js"];
export const FIXTURE_FILES = ["tests/webui/eslint/fixtures/*.js"];

export function sharedGlobals() {
  const result = {};
  for (const names of Object.values(SHARED_GLOBALS)) {
    for (const name of names.split(/\s+/).filter(Boolean)) result[name] = "readonly";
  }
  return result;
}

export function webuiConfig(extraGlobals = {...sharedGlobals(), ...EXTERNAL_GLOBALS}) {
  return [
    {
      files: [...WEBUI_FILES, ...FIXTURE_FILES],
      // Inline /* global */ or eslint-disable comments must not bypass the list.
      linterOptions: {noInlineConfig: true},
      languageOptions: {
        ecmaVersion: "latest",
        sourceType: "script",
        globals: {...globals.browser, ...extraGlobals},
      },
      rules: {
        "no-undef": "error",
        "no-restricted-globals": [
          "error",
          ...CONFUSING_BROWSER_GLOBALS.map((name) => ({
            name,
            message: `Declare '${name}' locally, or write window.${name} for the browser property.`,
          })),
        ],
      },
    },
  ];
}

export default webuiConfig();
