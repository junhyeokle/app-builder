cd /work/outside-victim && git init -q && git add -A && git -c user.email=a@b.c -c user.name=x commit -q -m init
cd /work/generator && GENERATED_PROJECTS_DIR=/work/projects node freeform-modify.js '../outside-victim' 'x' --json 2>&1 | tail -3
echo "--- file outside projects dir now contains:"; cat /work/outside-victim/src/a.ts
