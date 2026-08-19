#!/usr/bin/env bash
# Publish the site to GitHub Pages.
#
#   ./deploy.sh <github-username> [repo-name]
#
# No repo name  -> USER SITE   -> https://<user>.github.io
# With one      -> PROJECT SITE-> https://<user>.github.io/<repo>/
#
# Requires `gh auth login` first. That step is interactive and involves your
# credentials, so it is yours to run -- nothing here will do it for you.
set -euo pipefail

USER="${1:?usage: ./deploy.sh <github-username> [repo-name]}"
REPO="${2:-${USER}.github.io}"

gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first."; exit 1; }

if ! gh repo view "$USER/$REPO" >/dev/null 2>&1; then
  echo ">> creating $USER/$REPO"
  gh repo create "$USER/$REPO" --public --source=. --remote=origin --push
else
  echo ">> $USER/$REPO exists; pushing"
  git remote get-url origin >/dev/null 2>&1 \
    || git remote add origin "https://github.com/$USER/$REPO.git"
  git push -u origin main
fi

# A user site (<user>.github.io) serves from main automatically. A project site
# needs Pages switched on and pointed at a branch.
if [ "$REPO" != "${USER}.github.io" ]; then
  echo ">> enabling Pages on the project site"
  gh api -X POST "repos/$USER/$REPO/pages" \
    -f "source[branch]=main" -f "source[path]=/" 2>/dev/null \
    || echo "   (already enabled, or enable it in Settings -> Pages)"
  echo ">> https://$USER.github.io/$REPO/"
else
  echo ">> https://$USER.github.io"
fi
echo ">> first publish takes a minute or two"
