# EVD-0012 — Full git-history secret scan (session 003, 2026-11-16)

Scope: `git log --all -p` over all 32 commits, added lines only, patterns via `-G`:
Google API key (`AIza…`), JWT (`eyJhbGciOi….…`), `postgres://user:pass@`, `sb_secret_…`, `sbp_…`, `EXPO_TOKEN=<value>`, `GEMINI_API_KEY=<value>`, `<20 letters>.supabase.co`.

Result: 0 hits for every credential pattern. 1 hit for a Supabase hostname: `PROBLEM.md` names the legacy project (`flw***aa`) while stating it resolved NXDOMAIN on 2026-11-04 (a project ref is an identifier, not a credential).
Consistent with the owner's statement that the legacy project was deleted (Q-0002) — still not probed by the audit.

Limitations: pattern-based; a secret in an unusual format would not match. Only reachable history (`--all`), no reflog/dangling objects.
