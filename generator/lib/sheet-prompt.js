// The design sheet (lib/design-sheet.js) as the build sees it: a section of
// freeform.js's cached prefix, after the creator's messages and the DECISIONS.
// The sheet is what the creator reviewed, edited and pressed "이대로 만들기"
// on, so it is the last word on scope: an OFF feature must not appear at all,
// creator-set items are binding, AI-filled items are defaults.
const { loadMoods, LOGIN_LABEL } = require('./design-sheet');

const SCHEME_TEXT = {
  light: 'light (light background)',
  dark: 'dark (dark background)',
  system: "follows the phone's light/dark setting",
};

const tag = (source) => (source === 'creator' ? '[creator]' : '[AI default]');

const LOGIN_TEXT = {
  none: 'no sign-up, login or logout screen at all - the platform signs each phone in by itself',
  simple: 'sign up with an id (or e-mail) and a password and use the app right away - no confirmation mail step anywhere',
  email: 'sign up, open the confirmation mail, then log in',
  id: 'one "아이디" field and one button, no password anywhere; logging out returns to that field so testers can switch people',
};

/**
 * The prompt section for a validated sheet ('' for none). shared: the build
 * goes through the platform's data service (lib/shared-data): the account
 * rules are then rule 1's, for the same login method.
 */
function sheetPromptSection(sheet, moods = loadMoods(), { shared = false } = {}) {
  if (!sheet) return '';
  const name = (id) => sheet.features.find((f) => f.id === id)?.title || id;
  const on = sheet.features.filter((f) => f.on);
  const off = sheet.features.filter((f) => !f.on);
  const mood = moods.find((m) => m.key === sheet.look.mood);
  const moodPrimary = mood?.primary?.[sheet.look.scheme === 'dark' ? 'dark' : 'light'];

  const lines = [
    '---DESIGN SHEET---',
    'The creator reviewed and edited this design sheet, then pressed "build". It is the final word on scope: where it differs from the conversation or the DECISIONS above, the sheet wins (it is the newer decision).',
    '- Items tagged [creator] were set by the creator: build them exactly as written.',
    '- Items tagged [AI default] are defaults: follow them unless they conflict with a [creator] item or the platform rules.',
    '- Features listed as OFF must NOT be built: no screen, tab, button, placeholder, "coming soon" or setting for them.',
    '- User-visible text is Korean unless the creator asked for another language or a bilingual app.',
    '',
    `App name: ${sheet.appName}`,
    ...(sheet.summary ? [`One-line summary: ${sheet.summary}`] : []),
    '',
    'Features to build (ON):',
    ...on.map((f) => `- ${tag(f.source)} ${f.title}${f.what ? ` - ${f.what}` : ''}`),
  ];
  if (off.length > 0) {
    lines.push('', 'Features switched OFF (do not build any part of them):', ...off.map((f) => `- ${f.title}`));
  }
  lines.push(
    '',
    'Screens (build these screens with this content; add only what navigation between them needs):',
    ...sheet.screens.map((s) => {
      const feats = s.features.filter((id) => on.some((f) => f.id === id)).map(name);
      return `- ${tag(s.source)} ${s.name}${s.shows ? `: ${s.shows}` : ''}${feats.length ? ` (features: ${feats.join(', ')})` : ''}`;
    })
  );
  if (sheet.data.length > 0) {
    lines.push('', 'What the app keeps:', ...sheet.data.map((d) => `- ${d}`));
  }
  if (sheet.sharing) {
    lines.push(
      '',
      `Who uses the data ${tag(sheet.sharing.source)}: ${sheet.sharing.shared ? "several people's accounts use the SAME data" : 'each person uses the app on their own; nobody sees anyone else\'s data'}.`,
      ...(sheet.sharing.access.length > 0 ? ['Who sees and changes what (build the screens so each person sees and does exactly this):', ...sheet.sharing.access.map((a) => `- ${a}`)] : [])
    );
  }
  const look = sheet.look;
  lines.push(
    '',
    `Look ${tag(look.source)}:`,
    `- mood: ${look.mood}${mood ? ` (${mood.name}${mood.character ? ` - ${mood.character}` : ''})` : ''}`,
    `- colour scheme: ${SCHEME_TEXT[look.scheme] || SCHEME_TEXT.light}`,
    `- primary colour: ${look.primary || (moodPrimary ? `${moodPrimary} (the mood's own)` : "the mood's own")}`,
    ...(look.colors ? [`- palette the creator described: ${Object.entries(look.colors).map(([k, v]) => `${k} ${v}`).join(', ')}`] : []),
    ...(look.layout ? [`- layout: ${look.layout}`] : [])
  );
  if (sheet.login) {
    lines.push('', `Login ${tag(sheet.login.source)}: ${LOGIN_LABEL[sheet.login.method]} (${LOGIN_TEXT[sheet.login.method]}). ${shared ? "The platform's account rules (rule 1) say exactly how." : 'Rule 3 says exactly how.'}`);
  }
  if (sheet.answered.length > 0) {
    lines.push('', 'Open questions the AI decided (defaults):', ...sheet.answered.map((a) => `- ${a.question} -> ${a.answer}`));
  }
  lines.push('---END DESIGN SHEET---');
  return lines.join('\n');
}

module.exports = { sheetPromptSection };
