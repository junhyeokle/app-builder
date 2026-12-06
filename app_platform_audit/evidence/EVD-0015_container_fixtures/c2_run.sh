set -e
cd /work/projects/tmpl-test && git init -q && git add -A && git -c user.email=a@b.c -c user.name=x commit -q -m init
cd /work/generator
echo "--- marker before:"; ls /work | grep MARKER || echo "(none)"
GENERATED_PROJECTS_DIR=/work/projects node modify.js tmpl-test '버튼 색을 파란색으로 바꿔줘 $(touch /work/MARKER_shell_injection_via_chat_message)' --json 2>&1 | tail -4 || true
echo "--- marker after:"; ls /work | grep MARKER || echo "(none)"
