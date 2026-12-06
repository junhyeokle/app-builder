// Keeps a modification (modify.js, freeform-modify.js) all-or-nothing on
// disk. The invariant: after a modification that is cancelled, killed or
// rolled back, the project's source, its preview (dist/) and its database all
// match the last commit.
//
// How each piece holds it:
//   - The project's last commit is always a known-good state: generation
//     commits its result once the build passes (freeform.js / generate.js),
//     and every applied modification commits right after its changes land.
//     Nothing commits "whatever is on disk" as a snapshot.
//   - The model only writes under src/ (lib/scaffold.js resolveModelPath),
//     and the preview export is staged until publishPreview()
//     (lib/build-validate.js).
//   - A cancel (SIGTERM to the process group, platform
//     lib/generator-runs.ts) while files are being edited restores the tree
//     and drops the staged preview. Once the database has been touched, the
//     change can no longer be undone safely, so a signal there is ignored and
//     the run finishes normally (commit, preview, RESULT_JSON, exit 0); the
//     platform then treats it as applied, not cancelled.
//   - SIGKILL or a host crash skips all handlers, so the next modification
//     starts with cleanStart(), which throws away leftover edits.
//
// "The tree" is exactly what a modification may write: src/ (the model's
// files) and supabase/schema.sql (freeform-modify.js appends new tables).
// Changes elsewhere come from the pipeline itself (e.g. eas init rewriting
// app.json) and are left alone.
const { execFileSync } = require('child_process');
const { discardPreview } = require('./build-validate');
const { ensureOwnRepo, gitEnv } = require('./scaffold');

const BOT = ['-c', 'user.email=bot@appbuilder.local', '-c', 'user.name=App Builder Bot'];

// argv array, never a shell string: the commit message carries the user's raw
// request, and a shell command line let $(...) in it run on the server.
function git(args, cwd) {
  // gitEnv: no inherited GIT_* variables can point this at another repo.
  return execFileSync('git', args, { cwd, env: gitEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const MODIFIABLE = ['src', 'supabase/schema.sql'];

// Restore the modifiable paths to HEAD. "git checkout -- <path>" fails on a
// path HEAD does not track, so only tracked ones are checked out; an
// untracked schema.sql (written by a modification of a project that had
// none) is removed by the clean.
function revertModifiable(projectDir) {
  const tracked = MODIFIABLE.filter((p) => git(['ls-files', '--', p], projectDir).trim() !== '');
  if (tracked.length) git(['checkout', '--', ...tracked], projectDir);
  git(['clean', '-fd', '--', ...MODIFIABLE], projectDir);
}

function hasHead(projectDir) {
  try {
    git(['rev-parse', '--verify', '-q', 'HEAD'], projectDir);
    return true;
  } catch {
    return false;
  }
}

// Back to the last commit for src/ and supabase/schema.sql (untracked files
// there removed; ignored paths such as dist/ and .expo/ are left alone), and
// the staged preview dropped.
function restoreLastCommit(projectDir) {
  revertModifiable(projectDir);
  discardPreview(projectDir);
}

/**
 * Call before a modification writes anything. Leftovers of a run that was
 * killed without running its handlers are edits under src/ or to
 * supabase/schema.sql - nothing else writes there between commits - so
 * those are reverted. Changes elsewhere are left alone.
 *
 * A project with no commit at all (a generation whose final commit never
 * ran) gets one now, from what is on disk: that can only be the generated
 * app, since every modification ends in a commit and could not have run
 * without one. Without it there is nothing to roll back to.
 *
 * Returns what it did: 'clean', 'restored' or 'baseline'.
 */
function cleanStart(projectDir) {
  // Never on an enclosing repo: a broken .git is moved aside (lib/scaffold.js).
  ensureOwnRepo(projectDir);
  if (!hasHead(projectDir)) {
    git(['add', '-A'], projectDir);
    git([...BOT, 'commit', '-q', '--allow-empty', '-m', 'Baseline before first modification'], projectDir);
    return 'baseline';
  }
  discardPreview(projectDir);
  const dirty = git(['status', '--porcelain', '--', ...MODIFIABLE], projectDir).trim();
  if (!dirty) return 'clean';
  revertModifiable(projectDir);
  return 'restored';
}

/**
 * Arm SIGTERM/SIGINT handling for the edit-to-commit window. Returns
 * { committing(), abort(), done() }:
 *   - until committing(): a signal restores the last commit and exits 1;
 *   - after committing() (call it right before the first database change):
 *     a signal is ignored - the run finishes and exits 0 as usual;
 *   - abort() restores the last commit if still editing (for an unexpected
 *     throw - e.g. the repair call failing - that would otherwise leave the
 *     edits on disk);
 *   - done() removes the handlers (call it after the result is printed, or
 *     after any rollback that ends the run).
 */
function guardModification(projectDir) {
  let phase = 'editing';
  const onSignal = (signal) => {
    if (phase === 'committing') {
      console.error(`Received ${signal} - finishing anyway, the database may already have this change.`);
      return;
    }
    console.error(`Received ${signal} - restoring the last committed state.`);
    try {
      restoreLastCommit(projectDir);
    } catch (err) {
      console.error('Restore failed:', err.message);
    }
    process.exit(1);
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  return {
    committing() {
      phase = 'committing';
    },
    abort() {
      if (phase === 'editing') restoreLastCommit(projectDir);
    },
    done() {
      process.off('SIGTERM', onSignal);
      process.off('SIGINT', onSignal);
    },
  };
}

/**
 * Commit a modification whose database change may already have landed.
 * One retry after a short pause, for a transient failure; if that fails
 * too, throw WITHOUT reverting:
 * the database keeps the change either way, and since modifications are
 * additive only (new columns/tables), a database ahead of the code is
 * harmless, while reverting here would only lose the user's change. The
 * next modification's cleanStart() reverts the uncommitted files.
 */
function commitModification(projectDir, message) {
  for (let attempt = 1; ; attempt++) {
    try {
      git(['add', '-A'], projectDir);
      // --allow-empty: a change that rewrote files identically is still applied.
      git([...BOT, 'commit', '-q', '--allow-empty', '-m', message], projectDir);
      return;
    } catch (err) {
      const reason = String(err.stderr || err.message).trim();
      if (attempt >= 2) {
        throw new Error(
          `git commit failed twice after the change was applied (${reason}). ` +
            'The files are left uncommitted; the next modification will revert them.'
        );
      }
      console.error(`git commit failed (${reason}) - retrying once.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}

module.exports = { cleanStart, guardModification, restoreLastCommit, commitModification };
