// Builds the UI kit's machine-readable catalogue from the kit source (app-template/src/ui):
//   src/ui/catalog.json        rules, every part with its props (name, type, required, default, comment), purpose, example
//   src/ui/moods.catalog.json  every mood: key, Korean/English name, one-line character, primary colour per scheme, structure
// Props come from the TypeScript source; purposes and examples from src/ui/catalog.meta.mjs.
// Fails when a part exported from src/ui/index.ts has no meta entry or a meta entry has no source.
//   node scripts/ui-kit-catalog.mjs          write both files
//   node scripts/ui-kit-catalog.mjs --check  exit 1 when the files are out of date (nothing written)
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const UI = join(here, '..', '..', 'app-template', 'src', 'ui');
const ts = createRequire(join(here, '..', '..', 'app-template', 'package.json'))('typescript');
const { MOODS } = await import(pathToFileURL(join(UI, 'moods.ts')).href);
const { rules, parts: meta } = await import(pathToFileURL(join(UI, 'catalog.meta.mjs')).href);

const SKIP = new Set(['examples.tsx', 'base.tsx']);
const files = readdirSync(UI).filter((f) => /\.tsx?$/.test(f) && !SKIP.has(f));
const sources = files.map((f) => ts.createSourceFile(f, readFileSync(join(UI, f), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));

const types = new Map();
const funcs = new Map();
for (const sf of sources) sf.forEachChild((n) => {
  if (ts.isTypeAliasDeclaration(n)) types.set(n.name.text, n);
  if (ts.isFunctionDeclaration(n) && n.name) funcs.set(n.name.text, n);
});

function members(node, out = []) {
  if (!node) return out;
  if (ts.isTypeLiteralNode(node)) node.members.forEach((m) => ts.isPropertySignature(m) && out.push(m));
  else if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) node.types.forEach((x) => members(x, out));
  else if (ts.isParenthesizedTypeNode(node)) members(node.type, out);
  else if (ts.isTypeReferenceNode(node) && types.has(node.typeName.getText())) members(types.get(node.typeName.getText()).type, out);
  return out;
}
const clean = (s) => s.replace(/\s+/g, ' ').trim();
function propsOf(name, fn) {
  const node = types.get(`${name}Props`)?.type ?? fn.parameters[0]?.type;
  const byName = new Map();
  for (const m of members(node)) {
    const key = m.name.getText();
    const doc = ts.getJSDocCommentsAndTags(m).find(ts.isJSDoc);
    const comment = doc ? (typeof doc.comment === 'string' ? doc.comment : (doc.comment ?? []).map((c) => c.text).join('')) : '';
    const def = doc?.tags?.find((tg) => tg.tagName.text === 'default');
    const type = clean(m.type?.getText() ?? 'unknown');
    const prev = byName.get(key);
    if (prev) {
      if (type !== 'undefined' && !prev.type.split(' | ').includes(type)) prev.type = prev.type === 'undefined' ? type : `${prev.type} | ${type}`;
      prev.required &&= !m.questionToken;
      continue;
    }
    byName.set(key, { name: key, type, required: !m.questionToken, ...(def && typeof def.comment === 'string' ? { default: clean(def.comment) } : {}), ...(comment ? { description: clean(comment) } : {}) });
  }
  return [...byName.values()];
}

const problems = [];
const out = [];
for (const [name, m] of Object.entries(meta)) {
  const fn = funcs.get(name);
  if (!fn) { problems.push(`meta entry "${name}" has no function in src/ui`); continue; }
  out.push({ name, purpose: m.purpose, ...(m.signature ? { signature: m.signature } : { props: propsOf(name, fn) }), ...(m.example ? { example: m.example } : {}) });
}
const index = readFileSync(join(UI, 'index.ts'), 'utf8');
const exported = [...index.matchAll(/^export \{([^}]+)\} from/gm)].flatMap((m) => m[1].split(',').map((s) => s.trim())).filter((n) => funcs.has(n));
for (const n of exported) if (!meta[n]) problems.push(`"${n}" is exported from index.ts but has no entry in catalog.meta.mjs`);
for (const n of Object.keys(meta)) if (!exported.includes(n)) problems.push(`"${n}" has a catalogue entry but is not exported from index.ts`);
if (problems.length) { console.log(problems.join('\n')); process.exit(1); }

const moods = Object.entries(MOODS).map(([key, m]) => ({
  key, name: m.name, en: m.en, character: m.character,
  primary: { light: m.light.primary, dark: m.dark.primary },
  background: { light: m.light.bg, dark: m.dark.bg },
  surface: m.surface, button: m.button, list: m.list, density: m.density, layout: m.layout,
  ...(m.preferredScheme ? { preferredScheme: m.preferredScheme } : {}),
}));
const catalog = JSON.stringify({ importPath: '@/ui', rules, moods: moods.map(({ key, name, en, character, layout, preferredScheme }) => ({ key, name, en, character, layout, ...(preferredScheme ? { preferredScheme } : {}) })), parts: out }, null, 1) + '\n';
const moodsJson = JSON.stringify({ moods }, null, 1) + '\n';

const targets = [[join(UI, 'catalog.json'), catalog], [join(UI, 'moods.catalog.json'), moodsJson]];
if (process.argv.includes('--check')) {
  const stale = targets.filter(([f, text]) => { try { return readFileSync(f, 'utf8') !== text; } catch { return true; } }).map(([f]) => f);
  if (stale.length) { console.log(`out of date (run node scripts/ui-kit-catalog.mjs): ${stale.join(', ')}`); process.exit(1); }
  console.log(`catalogue in sync: ${out.length} parts, ${moods.length} moods`);
} else {
  for (const [f, text] of targets) writeFileSync(f, text);
  console.log(`catalog.json: ${out.length} parts, ${out.reduce((a, p) => a + (p.props?.length ?? 0), 0)} props; moods.catalog.json: ${moods.length} moods`);
}
