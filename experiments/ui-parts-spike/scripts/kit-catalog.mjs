// Builds src/kit/catalog.json from the kit source (props, types, defaults, comments, tokens read) plus catalog.meta.mjs (Korean purpose, variants, states, do/don't, example).
// Fails if an exported part has no meta entry, or a meta entry has no source. Run: node --no-warnings scripts/kit-catalog.mjs
import ts from 'typescript';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOODS } from '../src/kit/moods.ts';
import { intro, parts as meta } from '../src/kit/catalog.meta.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'kit');
const files = readdirSync(root).filter((f) => /\.tsx$/.test(f) && !['Gallery.tsx', 'examples.tsx', 'KitRoot.tsx', 'base.tsx'].includes(f));
const sources = files.map((f) => ts.createSourceFile(f, readFileSync(join(root, f), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));

const types = new Map(); const funcs = new Map();
for (const sf of sources) sf.forEachChild((n) => {
  if (ts.isTypeAliasDeclaration(n)) types.set(n.name.text, n);
  if (ts.isFunctionDeclaration(n) && n.name && /^[A-Za-z]/.test(n.name.text)) funcs.set(n.name.text, n);
});

function members(node, out = []) {
  if (!node) return out;
  if (ts.isTypeLiteralNode(node)) node.members.forEach((m) => ts.isPropertySignature(m) && out.push(m));
  else if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) node.types.forEach((t) => members(t, out));
  else if (ts.isParenthesizedTypeNode(node)) members(node.type, out);
  else if (ts.isTypeReferenceNode(node) && types.has(node.typeName.getText())) members(types.get(node.typeName.getText()).type, out);
  return out;
}
const clean = (s) => s.replace(/\s+/g, ' ').trim();
function propsOf(name, fn) {
  let node = types.get(`${name}Props`)?.type;
  if (!node) { const p = fn.parameters[0]?.type; node = p; }
  const byName = new Map();
  for (const m of members(node)) {
    const key = m.name.getText();
    const doc = ts.getJSDocCommentsAndTags(m).find(ts.isJSDoc);
    const comment = doc ? (typeof doc.comment === 'string' ? doc.comment : (doc.comment ?? []).map((c) => c.text).join('')) : '';
    const def = doc?.tags?.find((t) => t.tagName.text === 'default');
    const prev = byName.get(key);
    const type = clean(m.type?.getText() ?? 'unknown');
    if (prev) { if (!prev.type.includes(type)) prev.type += ' | ' + type; prev.required &&= !m.questionToken; continue; }
    byName.set(key, { name: key, type, required: !m.questionToken, default: def ? clean(typeof def.comment === 'string' ? def.comment : '') : undefined, description: clean(comment) });
  }
  // a prop that only some union members have is optional
  return [...byName.values()].map((p) => ({ ...p, default: p.default || undefined }));
}
function tokensOf(fn) {
  const text = fn.getText();
  const set = new Set();
  for (const m of text.matchAll(/\bt\.c\.(\w+)/g)) set.add(`color.${m[1]}`);
  for (const m of text.matchAll(/\bcolor=["'](\w+)["']/g)) set.add(`color.${m[1]}`);
  for (const m of text.matchAll(/\bt\.s\.(\w+)/g)) set.add(`space.${m[1]}`);
  for (const m of text.matchAll(/\bt\.r\.(\w+)/g)) set.add(`radius.${m[1]}`);
  for (const m of text.matchAll(/\bt\.type\.(\w+)|variant=["'](display|title|headline|body|sub|label|caption)["']/g)) set.add(`type.${m[1] ?? m[2]}`);
  if (/\bt\.elev|cardElev/.test(text)) set.add('elevation');
  if (/\bt\.minTouch/.test(text)) set.add('minTouch');
  if (/\bt\.bw\b/.test(text)) set.add('borderWidth');
  if (/\bt\.rowPad/.test(text)) set.add('density.rowPad');
  return [...set].sort();
}
function usesOf(fn, names) {
  return names.filter((n) => n !== fn.name.text && new RegExp(`<${n}[\\s>/]`).test(fn.getText()));
}

const out = [];
const problems = [];
const allNames = Object.keys(meta);
for (const [name, m] of Object.entries(meta)) {
  const fn = funcs.get(name);
  if (!fn) { problems.push(`meta entry "${name}" has no function in the source`); continue; }
  out.push({
    name, purpose: m.purpose, props: propsOf(name, fn), variants: m.variants, states: m.states,
    tokens: tokensOf(fn), uses: usesOf(fn, allNames), do: m.do, dont: m.dont, example: m.example,
  });
}
// every public part exported from index.ts must have meta
const index = readFileSync(join(root, 'index.ts'), 'utf8');
const exported = [...index.matchAll(/export \{([^}]+)\} from/g)].flatMap((m) => m[1].split(',').map((s) => s.trim())).filter((n) => /^(use[A-Z]|[A-Z])/.test(n) && funcs.has(n));
for (const n of exported) if (!meta[n]) problems.push(`exported "${n}" has no catalogue meta`);

const tokenNames = Object.keys(MOODS.cozy.light);
const missingColors = tokenNames.filter((c) => !(c in intro.tokens.colors));
const extraColors = Object.keys(intro.tokens.colors).filter((c) => !tokenNames.includes(c));
if (missingColors.length || extraColors.length) problems.push(`colour docs out of sync with moods.ts: missing [${missingColors}] extra [${extraColors}]`);

if (problems.length) { console.log(problems.join('\n')); process.exit(1); }
writeFileSync(join(root, 'catalog.json'), JSON.stringify({ rules: intro.rules, tokens: { ...intro.tokens, moodNames: Object.fromEntries(Object.entries(MOODS).map(([k, v]) => [k, v.name])) }, parts: out }, null, 1) + '\n');
console.log(`catalog.json: ${out.length} parts, ${out.reduce((a, p) => a + p.props.length, 0)} props, ${out.filter((p) => p.tokens.length).length} with tokens read`);
