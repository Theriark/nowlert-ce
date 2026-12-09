// #746 (Test Engineer F-3, G-2, G-4, G-5, G-6): the audit action labels
// ("Destination · Create") are consistent in every language, so a word for a
// resource or an action never changes from one label to the next.
//
// - A resource part ("Destination", "Email") is the language's standalone
//   term for it, in every label. Two sub-resources keep one label word that
//   differs from the standalone UI word, because that word means something
//   else in the UI: "Target" (the UI's delivery target; under Backup it is
//   the backup destination) and, in zh, "Message" (an email under Email).
// - An action part ("Create") reads the same in every label, and equals its
//   generic translation, which the label fallback of auditActionLabel uses.
//   Noun-style languages (el, pl, fr, cs, fi, it, ro, ru, tr, uk) name actions
//   with nouns ("Utworzenie"); their words shared with a button ("Delete",
//   "Usuń") keep the button's verb, so there the label noun is checked for
//   consistency only.
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import test from "node:test";
import {fileURLToPath} from "node:url";

import {auditActionLabels} from "../../tools/i18n_extract.mjs";

const I18N = fileURLToPath(new URL("../../src/webui/i18n/", import.meta.url));
const LANGUAGES = readdirSync(I18N).filter((name) => name.endsWith(".json") && name !== "source.json").map((name) => name.slice(0, -5));
const catalogue = (code) => JSON.parse(readFileSync(join(I18N, `${code}.json`), "utf8"));
const LABELS = auditActionLabels().filter((label) => label.includes(" · "));

export const NOUN_STYLE = new Set(["el", "pl", "fr", "cs", "fi", "it", "ro", "ru", "tr", "uk"]);
// Action words that are also UI buttons (verbs in every language).
const BUTTON_WORDS = new Set([
  "Approve private network", "Change severity", "Clear", "Delete", "Disable", "Duplicate", "Enable", "Ignore",
  "Ignore sender", "Mute similar", "Password", "Preview", "Reprocess", "Restart", "Restore", "Revoke", "Rotate",
  "Test", "Withdraw private network",
]);
const CONTEXT_RESOURCES = {Target: () => true, Message: (code) => code === "zh"};

// #746 Test Engineer H-1, I-2: in the verb-style languages with verb forms
// every action word that is a verb in English is a verb ("Eksportér", not
// "Eksport"; sv "Logga", not "Logg"), the verb phrases too. Promote turns an
// email into an alert ("Gør til alarm"), and nb uses the imperative throughout
// ("Behandl", #746 review r6).
// The generic part and every label use it; a noun slipping in fails here.
const VERB_STYLE_ACTIONS = {
  da: {"Apply": "Anvend", "Check": "Tjek", "Complete": "Fuldfør", "Create": "Opret", "Dismiss": "Afvis", "Export": "Eksportér", "Import": "Importér", "Login": "Log ind", "Logout": "Log ud", "Mirror": "Spejl", "Process": "Behandl", "Promote": "Gør til alarm", "Rename": "Omdøb", "Run": "Kør", "Setup": "Konfigurér", "Share": "Del", "Start": "Start", "Submit": "Indsend", "Suppress": "Undertryk", "Sync": "Synkroniser", "Update": "Opdater", "Log": "Log", "Database migrate": "Migrér database", "Routes update": "Opdater ruter"},
  de: {"Apply": "Anwenden", "Check": "Prüfen", "Complete": "Abschließen", "Create": "Erstellen", "Dismiss": "Ausblenden", "Export": "Exportieren", "Import": "Importieren", "Login": "Anmelden", "Logout": "Abmelden", "Mirror": "Spiegeln", "Process": "Verarbeiten", "Promote": "Hochstufen", "Rename": "Umbenennen", "Run": "Ausführen", "Setup": "Einrichten", "Share": "Teilen", "Start": "Starten", "Submit": "Übermitteln", "Suppress": "Unterdrücken", "Sync": "Synchronisieren", "Update": "Aktualisieren", "Log": "Protokollieren", "Database migrate": "Datenbank migrieren", "Routes update": "Routen aktualisieren"},
  es: {"Apply": "Aplicar", "Check": "Comprobar", "Complete": "Completar", "Create": "Crear", "Dismiss": "Descartar", "Export": "Exportar", "Import": "Importar", "Login": "Iniciar sesión", "Logout": "Cerrar sesión", "Mirror": "Replicar", "Process": "Procesar", "Promote": "Promover", "Rename": "Cambiar nombre", "Run": "Ejecutar", "Setup": "Configurar", "Share": "Compartir", "Start": "Iniciar", "Submit": "Enviar", "Suppress": "Suprimir", "Sync": "Sincronizar", "Update": "Actualizar", "Log": "Registrar", "Database migrate": "Migrar base de datos", "Routes update": "Actualizar rutas"},
  nb: {"Apply": "Bruk", "Check": "Sjekk", "Complete": "Fullfør", "Create": "Opprett", "Dismiss": "Avvis", "Export": "Eksporter", "Import": "Importer", "Login": "Logg på", "Logout": "Logg av", "Mirror": "Speil", "Process": "Behandl", "Promote": "Gjør til varsel", "Rename": "Gi nytt navn", "Run": "Kjør", "Setup": "Sett opp", "Share": "Del", "Start": "Start", "Submit": "Send inn", "Suppress": "Undertrykk", "Sync": "Synkroniser", "Update": "Oppdater", "Log": "Logg", "Database migrate": "Migrer database", "Routes update": "Oppdater ruter"},
  nl: {"Apply": "Toepassen", "Check": "Controleren", "Complete": "Voltooien", "Create": "Aanmaken", "Dismiss": "Sluiten", "Export": "Exporteren", "Import": "Importeren", "Login": "Aanmelden", "Logout": "Afmelden", "Mirror": "Spiegelen", "Process": "Verwerken", "Promote": "Doorzetten", "Rename": "Hernoemen", "Run": "Uitvoeren", "Setup": "Instellen", "Share": "Delen", "Start": "Starten", "Submit": "Indienen", "Suppress": "Onderdrukken", "Sync": "Synchroniseren", "Update": "Bijwerken", "Log": "Vastleggen", "Database migrate": "Database migreren", "Routes update": "Routes bijwerken"},
  pt: {"Apply": "Aplicar", "Check": "Verificar", "Complete": "Concluir", "Create": "Criar", "Dismiss": "Dispensar", "Export": "Exportar", "Import": "Importar", "Login": "Iniciar sessão", "Logout": "Terminar sessão", "Mirror": "Espelhar", "Process": "Processar", "Promote": "Promover", "Rename": "Mudar o nome", "Run": "Executar", "Setup": "Configurar", "Share": "Partilhar", "Start": "Iniciar", "Submit": "Enviar", "Suppress": "Suprimir", "Sync": "Sincronizar", "Update": "Atualizar", "Log": "Registar", "Database migrate": "Migrar base de dados", "Routes update": "Atualizar rotas"},
  sv: {"Apply": "Tillämpa", "Check": "Kontrollera", "Complete": "Slutför", "Create": "Skapa", "Dismiss": "Avfärda", "Export": "Exportera", "Import": "Importera", "Login": "Logga in", "Logout": "Logga ut", "Mirror": "Spegla", "Process": "Behandla", "Promote": "Gör till larm", "Rename": "Byt namn", "Run": "Kör", "Setup": "Konfigurera", "Share": "Dela", "Start": "Starta", "Submit": "Skicka", "Suppress": "Undertryck", "Sync": "Synkronisera", "Update": "Uppdatera", "Log": "Logga", "Database migrate": "Migrera databas", "Routes update": "Uppdatera rutter"},
};

for (const [code, expected] of Object.entries(VERB_STYLE_ACTIONS)) {
  test(`the ${code} action words are verbs`, () => {
    const words = catalogue(code);
    for (const [part, verb] of Object.entries(expected)) assert.equal(words[part], verb, `${code} ${part}`);
    for (const label of LABELS) {
      const part = label.split(" · ").at(-1);
      if (Object.hasOwn(expected, part)) assert.equal(words[label].split(" · ").at(-1), expected[part], `${code} ${label}`);
    }
  });
}

test("the audit action labels are many and every part is catalogued", () => {
  assert.ok(LABELS.length >= 100, String(LABELS.length));
  const source = new Set(JSON.parse(readFileSync(join(I18N, "source.json"), "utf8")));
  const missing = [...new Set(LABELS.flatMap((label) => label.split(" · ")))].filter((part) => !source.has(part));
  assert.deepEqual(missing, []);
});

for (const code of LANGUAGES) {
  test(`every audit action label in ${code} uses one word per resource and per action`, () => {
    const words = catalogue(code);
    const problems = [];
    const seen = new Map();
    for (const label of LABELS) {
      const english = label.split(" · ");
      const shown = String(words[label] || "").split(" · ");
      if (shown.length !== english.length) {
        problems.push(`${label}: "${words[label]}" has ${shown.length} parts`);
        continue;
      }
      english.forEach((part, index) => {
        const action = index === english.length - 1;
        const key = `${action ? "action" : "resource"} ${part}`;
        if (!seen.has(key)) seen.set(key, new Set());
        seen.get(key).add(shown[index]);
        const contextual = !action && CONTEXT_RESOURCES[part]?.(code);
        const nounOfButton = action && NOUN_STYLE.has(code) && BUTTON_WORDS.has(part);
        if (!contextual && !nounOfButton && shown[index] !== words[part]) {
          problems.push(`${label}: "${shown[index]}" is not the ${action ? "action" : "resource"} term "${words[part]}"`);
        }
      });
    }
    for (const [key, values] of seen) {
      if (values.size > 1) problems.push(`${key}: ${[...values].join(" / ")}`);
    }
    assert.deepEqual(problems, []);
  });
}

test("noun-style languages approve and withdraw private-network delivery with nouns (G-5)", () => {
  const expected = {
    pl: ["Zatwierdzenie sieci prywatnej", "Wycofanie zatwierdzenia sieci prywatnej"],
    fr: ["Approbation du réseau privé", "Retrait de l’approbation du réseau privé"],
    ru: ["Разрешение частной сети", "Отзыв разрешения частной сети"],
  };
  for (const [code, [approve, withdraw]] of Object.entries(expected)) {
    const words = catalogue(code);
    assert.equal(words["Destination · Approve private network"].split(" · ")[1], approve, code);
    assert.equal(words["Destination · Withdraw private network"].split(" · ")[1], withdraw, code);
  }
  // G-6: one word for Destination.
  for (const code of ["nb", "ru", "sv"]) {
    const words = catalogue(code);
    for (const label of LABELS.filter((item) => item.startsWith("Destination · "))) {
      assert.equal(words[label].split(" · ")[0], words["Destination"], `${code} ${label}`);
    }
  }
});

test("Promote turns an email into an alert, and nb actions are imperatives (#746 review r6)", () => {
  assert.equal(catalogue("da")["Promote"], "Gør til alarm");
  assert.equal(catalogue("nb")["Promote"], "Gjør til varsel");
  assert.equal(catalogue("sv")["Promote"], "Gör till larm");
  const nb = catalogue("nb");
  assert.equal(nb["Process"], "Behandl");
  assert.equal(nb["Reprocess"], "Behandl på nytt");
  assert.equal(nb["Email · Message · Reprocess"].split(" · ").at(-1), "Behandl på nytt");
});

test("an email made an alert is never called promoted in rank in da, nb, sv (#747 test F-2)", () => {
  const words = {da: ["alarm", /forfrem/i], nb: ["varsel", /forfrem/i], sv: ["larm", /befordr/i]};
  for (const [code, [alert, rank]] of Object.entries(words)) {
    const catalogue = JSON.parse(readFileSync(join(I18N, `${code}.json`), "utf8"));
    for (const key of ["Promote", "Promoted", "The email was promoted, but destination delivery failed.",
      "The email was promoted, but no Email Alerts route is assigned to a destination."]) {
      assert.ok(catalogue[key].includes(alert), `${code} ${key}: ${catalogue[key]}`);
      assert.doesNotMatch(catalogue[key], rank, `${code} ${key}`);
    }
  }
});
