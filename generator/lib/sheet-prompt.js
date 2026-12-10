// The design sheet (lib/design-sheet.js) as the build sees it: a section of
// freeform.js's cached prefix, after the creator's messages and the DECISIONS.
// The sheet is what the creator reviewed, edited and pressed "이대로 만들기"
// on, so it is the last word on scope: an OFF feature must not appear at all,
// creator-set items are binding, AI-filled items are defaults.
const { loadMoods } = require('./design-sheet');

const SCHEME_TEXT = {
  light: 'light (light background)',
  dark: 'dark (dark background)',
  system: "follows the phone's light/dark setting",
};

const tag = (source) => (source === 'creator' ? '[creator]' : '[AI default]');

/** The prompt section for a validated sheet ('' for none). */
function sheetPromptSection(sheet, moods = loadMoods()) {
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
    '- User-visible text stays in the language of the sheet (Korean).',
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
    lines.push('', 'What the app keeps (each person who uses the app sees only their own):', ...sheet.data.map((d) => `- ${d}`));
  }
  const look = sheet.look;
  lines.push(
    '',
    `Look ${tag(look.source)}:`,
    `- mood: ${look.mood}${mood ? ` (${mood.name}${mood.character ? ` - ${mood.character}` : ''})` : ''}`,
    `- colour scheme: ${SCHEME_TEXT[look.scheme] || SCHEME_TEXT.light}`,
    `- primary colour: ${look.primary || (moodPrimary ? `${moodPrimary} (the mood's own)` : "the mood's own")}`,
    ...(look.layout ? [`- layout: ${look.layout}`] : [])
  );
  if (sheet.answered.length > 0) {
    lines.push('', 'Open questions the AI decided (defaults):', ...sheet.answered.map((a) => `- ${a.question} -> ${a.answer}`));
  }
  lines.push('---END DESIGN SHEET---');
  return lines.join('\n');
}

module.exports = { sheetPromptSection };
