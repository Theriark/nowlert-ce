// The interface translation functions of app.js as an English page has
// them (no catalogue), for tests that run slices of the WebUI scripts in a
// vm context: spread ENGLISH_I18N into the context, or prepend
// ENGLISH_I18N_SOURCE to the code.
export const ENGLISH_I18N_SOURCE = `
function t(english, ...values) {
  const text = String(english ?? "");
  return values.length ? text.replace(/\\{(\\d+)\\}/g, (whole, slot) => (slot in values ? String(values[slot] ?? "") : whole)) : text;
}
function tHtml(markup) { return String(markup ?? ""); }
// Plural messages ("{0} route|{0} routes"): English has one and other.
function tPlural(key, count, ...values) {
  const forms = String(key ?? "").split("|");
  return t(forms[Number(count) === 1 ? 0 : forms.length - 1].trim(), ...values);
}
function countText(key, count) { return tPlural(key, Number(count || 0), formatNumber(Number(count || 0))); }
function translatable() { return true; }
function uiText(english) { return t(english); }
function formatNumber(value, options = {}) { return new Intl.NumberFormat("en-GB", options).format(Number(value)); }
function formatPercent(value, digits = 1) { return formatNumber(Number(value) / 100, { style: "percent", maximumFractionDigits: digits }); }
`;

export const ENGLISH_I18N = {
  t(english, ...values) {
    const text = String(english ?? "");
    return values.length ? text.replace(/\{(\d+)\}/g, (whole, slot) => (slot in values ? String(values[slot] ?? "") : whole)) : text;
  },
  tHtml(markup) { return String(markup ?? ""); },
  // Plural messages ("{0} route|{0} routes"): English has one and other.
  tPlural(key, count, ...values) {
    const forms = String(key ?? "").split("|");
    return ENGLISH_I18N.t(forms[Number(count) === 1 ? 0 : forms.length - 1].trim(), ...values);
  },
  countText(key, count) {
    const number = Number(count || 0);
    return ENGLISH_I18N.tPlural(key, number, ENGLISH_I18N.formatNumber(number));
  },
  translatable() { return true; },
  uiText(english) { return String(english ?? ""); },
  // app.js formatNumber and formatPercent in the en-GB installation language.
  formatNumber(value, options = {}) { return new Intl.NumberFormat("en-GB", options).format(Number(value)); },
  formatPercent(value, digits = 1) { return new Intl.NumberFormat("en-GB", {style: "percent", maximumFractionDigits: digits}).format(Number(value) / 100); },
};
