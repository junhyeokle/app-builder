import 'server-only';
import fs from 'fs';
import path from 'path';
import { moodsFrom, type Mood } from './design-sheet';

// The moods the design sheet offers: the UI kit's catalogue, the one source
// (the same file generator/lib/design-sheet.js and lib/ui-kit.js read). Read
// per request, so a catalogue change shows without a restart.
const MOODS_CATALOG = path.join(process.cwd(), '..', 'app-template', 'src', 'ui', 'moods.catalog.json');

/** The catalogue's moods. Throws when it is missing or unusable: there is no second list. */
export function loadMoods(): Mood[] {
  const moods = moodsFrom(JSON.parse(fs.readFileSync(MOODS_CATALOG, 'utf8')));
  if (!moods) throw new Error(`No usable mood in ${MOODS_CATALOG}`);
  return moods;
}

// A static preview of the kit (public/kit-preview/index.html, taking
// #mood=...&scheme=...), shown next to the sheet's look only when it exists.
export const KIT_PREVIEW_PATH = '/kit-preview/index.html';

export function hasKitPreview(): boolean {
  return fs.existsSync(path.join(process.cwd(), 'public', 'kit-preview', 'index.html'));
}
