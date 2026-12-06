# Requirement Traceability

Source for all rows: `README.md` at baseline (unchanged vs HEAD b904c1f) — status INTENDED only. "Implemented code" lists candidate locations by path, not verified behavior. MVP classification is the README's own; acceptance bar pending owner (Q-0012).

| Requirement ID | Source and version | Intended behavior | MVP / future / unknown | Implemented code | Test IDs | Observed behavior | Gap / Issue IDs |
|---|---|---|---|---|---|---|---|
| REQ-0001 | README §4 V0.1 #1 | Natural-language app description input | MVP | CMP-0001, CMP-0002 (chat) | — | not observed | |
| REQ-0002 | README §4 V0.1 #2 | Requirement analysis with follow-up questions when the request is insufficient | MVP | CMP-0006, CMP-0009 | — | not observed | |
| REQ-0003 | README §4 V0.1 #3 | Structured spec (screens, data models, features) from the clarified request | MVP | CMP-0006 | — | not observed | |
| REQ-0004 | README §4 V0.1 #4 | Template-based generation into fixed Expo + Supabase scaffold | MVP | CMP-0007, CMP-0016 | — | not observed | |
| REQ-0005 | README §4 V0.1 #5 | Generated project must build before being shown | MVP | CMP-0014 | — | not observed | |
| REQ-0006 | README §4 V0.1 #6 | In-browser preview via Expo Web immediately after generation | MVP | CMP-0004 | — | not observed | |
| REQ-0007 | README §4 V0.1 #7 | One-click APK build via EAS, downloadable | MVP | CMP-0015, CMP-0002 (apk) | — | not observed | Q-0009 |
| REQ-0008 | README §4 Added #1 | Post-generation modification limited to an allow-list; out-of-scope requests declined; git snapshot, build validation, automatic rollback | MVP (V0.2) | CMP-0008 | — | not observed | |
| REQ-0009 | README §4 Added #2 | Freeform generation via capability-discovery conversation ("experimental") | MVP (V0.2, experimental) | CMP-0009, CMP-0010 | — | not observed | |
| REQ-0010 | README §4 Added #3 | Auto-repair of failed builds, up to twice, logged | MVP (V0.2) | CMP-0014 | — | not observed | |
| REQ-0011 | README §6 | Per-project data isolation in the shared generated-apps project via table-name prefixing + RLS | MVP (architecture claim) | CMP-0013, CMP-0016, CMP-0018 | — | not observed | Q-0004 |
| REQ-0012 | README §5 #1, §6 | Users log in to the platform; builder accounts separate from generated apps' end users (two Supabase projects) | MVP | CMP-0003, CMP-0017 | — | env files point at two refs (EVD-0003); isolation not tested | |
| REQ-0013 | README §6 Pipeline | APK build is explicit/on-demand, never automatic on generation | MVP | CMP-0002 (apk), CMP-0015 | — | not observed | |
| REQ-0014 | README §6 Storage | Generated projects live outside the platform repo under `GENERATED_PROJECTS_DIR` | MVP | CMP-0019 | TEST-0004 | default path and 23 dirs observed on disk (EVD-0004) | Q-0008 |
| REQ-0015 | README §4 "Still out of scope" #5 vs HEAD commit | Freeform app modification — README: out of scope; code: present | UNKNOWN (contradiction) | CMP-0011 | — | file exists; not analysed | Q-0006 |

README goals 3–5 ("maintain the result app", "deployment comfortable", "non-developer friendly UI/UX") and user-flow steps 8–9 are too vague to trace; they need owner-defined acceptance criteria (Q-0012). ROADMAP/MILESTONES/PROBLEM requirements are added in Phase 1.

Do not assume product vision equals current MVP acceptance criteria.
