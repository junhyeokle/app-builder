// The note a creator reads after a build or a modification: what the app does,
// in plain 해요체. The generation prompt asks for exactly that (NOTE_RULE);
// plainNote() is the backstop for what models still write - library, storage
// and API names, internal mood ids, "디자인 시트" - so none of it reaches the
// chat. A sentence that still names something technical after the rewrites
// is left out rather than shown.
const { loadMoods, toHaeyo } = require('./design-sheet');

const NOTE_RULE =
  'Write it for the non-developer who asked for the app, in the language of the request (Korean: plain 해요체 ending in -요, never 합니다체): 2-3 short sentences on what the app does and, if anything was left out, what. No library, package, storage, database or API names, no file names or code, no internal ids or English design words - name a mood only by its Korean name. No markdown.';

// Rewrites first (internal words with a plain equivalent), then whatever is
// still technical drops its sentence.
const REWRITES = [
  [/\s*\((?:[^()]*?(?:AsyncStorage|Supabase|SQLite|Expo|React|API|DB|SQL|JSON|RLS|TokenProvider|localStorage|SecureStore)[^()]*?)\)/gi, ''],
  [/AsyncStorage|SecureStore|localStorage|SQLite/gi, '폰'],
  [/디자인\s*시트|설계\s*시트|design\s*sheet/gi, '설계서'],
  [/라이트\s*\/\s*다크\s*자동|light\s*\/\s*dark\s*auto/gi, '폰 밝기 모드에 맞춰'],
  [/룩은|무드는/g, '분위기는'],
  [/룩을|무드를/g, '분위기를'],
  [/룩이|무드가/g, '분위기가'],
  [/룩도|무드도/g, '분위기도'],
  [/무드/g, '분위기'],
  [/\*\*|__|`/g, ''],
];
const TECHNICAL = /\b(?:Supabase|Expo|React|Native|API|DB|SQL|JSON|RLS|TokenProvider|npm|package|component|props?|state|hook|router|schema|table|query|async|await|TypeScript|JavaScript)\b|컴포넌트|라이브러리|패키지|스키마|테이블|데이터베이스|서버리스/i;

/** The note in plain words, or `fallback` when nothing plain is left. */
function plainNote(note, fallback) {
  if (typeof note !== 'string' || !note.trim()) return fallback;
  let text = note.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of REWRITES) text = text.replace(pattern, replacement);
  // An internal mood id becomes the mood's Korean name.
  let moods = [];
  try {
    moods = loadMoods();
  } catch {
    moods = [];
  }
  for (const m of moods) text = text.replace(new RegExp(`\\b${m.key}\\b(\\s*분위기)?`, 'gi'), `${m.name} 분위기`);
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s && !TECHNICAL.test(s));
  const kept = /[가-힣]/.test(text) ? toHaeyo(sentences.join(' ')).text : sentences.join(' ');
  return kept.trim() || fallback;
}

module.exports = { NOTE_RULE, plainNote };
