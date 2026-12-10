// What language the GENERATED APP's interface is written in.
//
// Not the same thing as the language the pipeline talks to the user in: the
// prompts already say "answer in the same language as the request" for the
// note/declineReason fields, and that only governs the chat message sent
// back. Nothing told the model what language the app's own screens should
// be in, so it defaulted to English - a Korean user describing a Korean app
// in Korean got screens reading "Email", "Password", "No todos yet."
//
// Korean is the default, unless the creator asks for another language or a
// bilingual app (the rule text says so). The eventual design is
// a per-account setting on the platform that picks this, with more languages
// added one at a time; this module is the seam that setting will plug into -
// `appLanguageRules(project.language)` instead of `appLanguageRules()`.
const DEFAULT_APP_LANGUAGE = 'ko';

const LANGUAGES = {
  ko: {
    label: 'Korean (한국어)',
    // Spelled out rather than "write it in Korean", because the failure mode
    // is a model that translates the obvious headings and leaves placeholders,
    // empty states and error text in English.
    examples:
      'Examples: a sign-in button reads "로그인" not "Log in"; an empty list reads ' +
      '"아직 기록이 없어요" not "No items yet."; an input reads "제목을 입력하세요" not "Enter a title".',
  },
};

// Dropped into every generation/modification prompt. The code/UI split is the
// point: translating identifiers would break imports and column names, and a
// model told only "write in Korean" sometimes does exactly that.
function appLanguageRules(code = DEFAULT_APP_LANGUAGE) {
  const lang = LANGUAGES[code] ?? LANGUAGES[DEFAULT_APP_LANGUAGE];
  return `Interface language: EVERY string the end user of this app can see must be written in ${lang.label}. That covers screen titles, button labels, input placeholders, empty-state text, confirmation prompts, validation messages and error messages - not just the headings. ${lang.examples} The exception is the creator's own wish: if they ask for the app in another language or a bilingual app, follow that; content that is itself in another language (English words in a vocabulary quiz, a foreign menu) is shown as it is.

This applies ONLY to user-visible text. Identifiers stay in English exactly as they would otherwise be: variable, function and component names, file paths, database table and column names, and any key sent to or received from Supabase. Never translate those - doing so breaks imports and queries.`;
}

module.exports = { DEFAULT_APP_LANGUAGE, LANGUAGES, appLanguageRules };
