"use strict";

/* Interface languages.
 *
 * Every English interface string of the WebUI is listed in
 * src/webui/i18n/source.json (tools/i18n_extract.mjs builds it from the t()
 * calls of the scripts, the data-i18n text of index.html and the messages the
 * server sends). Each offered language has a catalogue
 * src/webui/i18n/<code>.json that translates every one of them;
 * tools/i18n_check.mjs and the WebUI tests keep them complete.
 *
 * Translation is opt-in: the server sends the catalogue of the installation's
 * language with the page (src/webui/service.py), app.js translates the static
 * page text marked data-i18n once at start, and the scripts pass each
 * interface string they show through t(). Nothing else on the page is ever
 * translated, so names and other data of the user stay exactly as typed.
 * Changing the language reloads the page in the new language.
 */
(() => {
  // Narrow layouts label table cells with CSS content ("Status"). Those
  // rules are repeated with the translated text in a constructed style sheet
  // (the page's Content-Security-Policy allows no inline style element).
  function translateStyleContent() {
    if (!I18N_CATALOGUE) return;
    if (typeof CSSStyleSheet !== "function" || !("adoptedStyleSheets" in document)) return;
    const rules = [];
    const collect = (list, wrap) => {
      for (const rule of list || []) {
        if (rule.cssRules && rule.media) {
          collect(rule.cssRules, (text) => wrap(`@media ${rule.media.mediaText} { ${text} }`));
          continue;
        }
        // Card labels inside a container query (Routing Flow Recent
        // Deliveries follow their panel's width, #745 test N-1).
        if (rule.cssRules && typeof CSSContainerRule === "function" && rule instanceof CSSContainerRule) {
          const condition = rule.containerQuery
            ? `${rule.containerName ? `${rule.containerName} ` : ""}${rule.containerQuery}`
            : rule.conditionText;
          collect(rule.cssRules, (text) => wrap(`@container ${condition} { ${text} }`));
          continue;
        }
        // The phone card fallback for browsers without container queries
        // (#745 review r2 note 1).
        if (rule.cssRules && typeof CSSSupportsRule === "function" && rule instanceof CSSSupportsRule) {
          collect(rule.cssRules, (text) => wrap(`@supports ${rule.conditionText} { ${text} }`));
          continue;
        }
        const match = rule.style?.content?.match(/^"(.*)"$/);
        if (!match || !translatable(match[1])) continue;
        rules.push(wrap(`${rule.selectorText} { content: ${JSON.stringify(t(match[1]))}; }`));
      }
    };
    for (const sheet of document.styleSheets) {
      let list;
      try { list = sheet.cssRules; } catch { continue; }
      collect(list, (text) => text);
    }
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules.join("\n"));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }

  // en-US and pt-BR exist only so an older saved value still displays. The
  // hidden attribute does not hide an <option> in every browser, so an alias
  // that is not the saved value is taken out of the list (and put back before
  // the next render) instead of showing "English" or "Português" twice.
  const regionalDetachedLanguageAliases = new Map();

  function regionalRestoreLanguageAliases() {
    const select = byId("preference-language");
    if (!select) return;
    for (const [value, option] of regionalDetachedLanguageAliases) {
      const canonical = select.querySelector(`option[value="${value === "en-US" ? "en-GB" : "pt-PT"}"]`);
      select.insertBefore(option, canonical ? canonical.nextSibling : null);
    }
    regionalDetachedLanguageAliases.clear();
  }

  function regionalNormalizeLanguageLabels() {
    const select = byId("preference-language");
    if (!select) return;

    const languageLabels = {
      "en-GB": "English",
      "en-US": "English",
      "pt-PT": "Português",
      "pt-BR": "Português",
    };

    for (const option of [...select.options]) {
      option.hidden = option.value === "en-US" || option.value === "pt-BR";
      if (languageLabels[option.value]) {
        option.textContent = languageLabels[option.value];
      }
      if (option.hidden && select.value !== option.value) {
        regionalDetachedLanguageAliases.set(option.value, option);
        option.remove();
      }
    }
  }

  // The page was sent in one language; when the saved language is another
  // one (changed by another administrator), it is loaded again
  // (reloadInLanguage in app.js loads it at most once per language).
  applyLanguage = function applyLanguageWithReload() {
    const language = String(state.preferences?.language || "en-GB");
    document.documentElement.lang = language;
    if (state.preferencesLoaded && !pageLanguageMatches(language)) reloadInLanguage(language);
  };

  const regionalOriginalNavigate = navigate;
  navigate = function navigateWithRegionalDraftReset(view, historyMode = "push") {
    const leavingSettings = state.currentView === "settings" && view !== "settings";
    if (leavingSettings) renderPreferences();
    const result = regionalOriginalNavigate(view, historyMode);
    if (view === "settings") renderPreferences();
    regionalNormalizeLanguageLabels();
    applyLanguage();
    return result;
  };

  const regionalOriginalRenderPreferences = renderPreferences;
  renderPreferences = function renderPreferencesWithLanguageLabels() {
    regionalRestoreLanguageAliases();
    const result = regionalOriginalRenderPreferences();
    regionalNormalizeLanguageLabels();
    return result;
  };

  const start = () => {
    translateStyleContent();
    regionalNormalizeLanguageLabels();
    renderPreferences();
    applyLanguage();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
