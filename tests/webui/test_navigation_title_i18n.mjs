import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import {ENGLISH_I18N} from "./english_t.mjs";

const read = name => readFileSync(new URL(`../../src/webui/${name}`, import.meta.url), "utf8");
const app = read("app.js");
const titles = app.match(/const VIEW_TITLES = \{[\s\S]*?\n\};/)[0];
const navigate = app.slice(app.indexOf("function navigate(view,"), app.indexOf("\nfunction renderDashboard()"));
const flow = read("routing_flow.js");
const wrapper = flow.slice(flow.indexOf("  const previousNavigate=navigate;"), flow.indexOf("  const previousExpire=expireSession;"));
const languageSelect = read("index.html").match(/<select id="preference-language">([\s\S]*?)<\/select>/)[1];
const languages = [...languageSelect.matchAll(/value="([^"]+)"/g)].map(match => match[1]);

for (const regionalFirst of [true, false]) {
  test(`navigation puts the page title of each view; regional wrapper first=${regionalFirst}`, () => {
    const title = { textContent: "Destinations", dataset: {}, children: [], tagName: "H1", closest: () => null };
    const element = { classList: { remove() {} }, setAttribute() {}, focus() {} };
    const context = vm.createContext({
      ...ENGLISH_I18N, I18N_CATALOGUE: null, title, URL, CustomEvent: class {},
      state: { currentView: "destinations", user: {}, preferences: { language: "en-GB" }, preferencesLoaded: true },
      byId: id => id === "page-title" ? title : id === "preference-language" ? null : element,
      document: { readyState: "loading", documentElement: {}, addEventListener() {}, dispatchEvent() {}, querySelectorAll: () => [] },
      window: { location: { href: "https://example.test/#destinations", hash: "#destinations", reload() { throw new Error("reloaded"); } }, history: { state: {}, replaceState() {}, pushState() {} } },
      isAdmin: () => true, closeProfileMenu() {}, setNavDrawer() {}, renderPreferences() {}, queueMicrotask() {},
      applyLanguage() {}, sync() {}, PAGE: "routing-flow", pageLanguageMatches: () => true,
    });
    vm.runInContext(`${titles}
VIEW_TITLES["routing-flow"]="Routing Flow";
${navigate}
function renderCurrentView(){ applyLanguage(); }`, context);
    for (const script of regionalFirst ? [read("i18n.js"), wrapper] : [wrapper, read("i18n.js")]) vm.runInContext(script, context);
    const views = vm.runInContext("Object.keys(VIEW_TITLES)", context);
    for (const language of languages) {
      context.state.preferences.language = language;
      for (const view of ["destinations", "routing-flow", ...views, "routing-flow"]) {
        context.navigate(view, "none");
        const settled = title.textContent;
        context.applyLanguage();
        assert.equal(title.textContent, settled, `${language}/${view}: the title changed after navigation`);
        if (view === "routing-flow") assert.equal(title.textContent, "Routing Flow");
      }
    }
  });
}
