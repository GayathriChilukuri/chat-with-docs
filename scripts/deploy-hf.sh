#!/usr/bin/env bash
# Publish the current commit to a Hugging Face Space (Docker SDK).
# Usage: scripts/deploy-hf.sh <hf-username>/<space-name>
# Needs: a Space already created with SDK "Docker", and `git` logged in to Hugging Face
# (a write token as the password, or `huggingface-cli login`). Secrets are set in the Space UI, not here.
set -euo pipefail
SPACE="${1:?usage: deploy-hf.sh <user>/<space>}"
TMP="$(mktemp -d)"
git archive HEAD | tar -x -C "$TMP"
# Spaces read their config from YAML front matter at the top of README.md.
{ printf -- '---\ntitle: Chat With Docs\nsdk: docker\napp_port: 7860\npinned: false\n---\n\n'; cat "$TMP/README.md"; } > "$TMP/README.hf" && mv "$TMP/README.hf" "$TMP/README.md"
cd "$TMP"
git init -q -b main
git add -A
git commit -qm "Deploy"
git push --force "https://huggingface.co/spaces/$SPACE" main
echo "Pushed. Open https://${SPACE%%/*}-${SPACE##*/}.hf.space (use this direct URL, not the huggingface.co page, so cookies work)."
