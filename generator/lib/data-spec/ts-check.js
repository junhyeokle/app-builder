// Type-checks generated client files against app-template's own tsconfig and
// its installed dependencies, without writing anything into app-template: the
// files go to a temp directory next to a tsconfig that extends app-template's.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const APP_TEMPLATE = path.resolve(__dirname, '..', '..', '..', 'app-template');

// files: { 'schema.ts': text, ... , 'screen.ts': text }; returns { ok, output }
function typecheck(files) {
  const tsc = path.join(APP_TEMPLATE, 'node_modules', '.bin', 'tsc');
  if (!fs.existsSync(tsc)) throw new Error('app-template dependencies are not installed (node_modules/.bin/tsc missing)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-spec-ts-'));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const tsconfig = {
      extends: path.join(APP_TEMPLATE, 'tsconfig.json'),
      compilerOptions: {
        noEmit: true,
        paths: { '@/*': [path.join(APP_TEMPLATE, 'src', '*')], '@supabase/supabase-js': [path.join(APP_TEMPLATE, 'node_modules', '@supabase', 'supabase-js')] },
        typeRoots: [path.join(APP_TEMPLATE, 'node_modules', '@types')],
        skipLibCheck: true,
      },
      include: [path.join(dir, '*.ts'), path.join(APP_TEMPLATE, 'expo-env.d.ts')],
    };
    const cfg = path.join(dir, 'tsconfig.json');
    fs.writeFileSync(cfg, JSON.stringify(tsconfig));
    const r = spawnSync(tsc, ['-p', cfg], { encoding: 'utf8', cwd: APP_TEMPLATE, timeout: 180000 });
    return { ok: r.status === 0, output: `${r.stdout}${r.stderr}`.trim() };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { typecheck };
