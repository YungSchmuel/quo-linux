#!/bin/sh
# Fill in your GitHub username, name and email everywhere, and rename the metainfo file.
# Usage: scripts/set-identity.sh <github-user> "<Your Name>" <you@example.com>
set -eu
[ $# -eq 3 ] || { echo "Usage: $0 <github-user> \"<Your Name>\" <email>"; exit 1; }
user=$1; name=$2; email=$3
cd "$(dirname "$0")/.."
grep -rlE 'GITHUB_USER|YOUR_NAME|YOUR_EMAIL' --exclude-dir=node_modules --exclude-dir=.git --exclude=set-identity.sh . |
  while read -r f; do
    sed -i "s|GITHUB_USER|$user|g; s|YOUR_NAME|$name|g; s|YOUR_EMAIL|$email|g" "$f"
  done
for f in packaging/linux/io.github.GITHUB_USER.*.xml; do
  [ -e "$f" ] && git mv -f "$f" "$(echo "$f" | sed "s|GITHUB_USER|$user|")" 2>/dev/null || mv "$f" "$(echo "$f" | sed "s|GITHUB_USER|$user|")"
done
echo "Done. Check with: git diff"
