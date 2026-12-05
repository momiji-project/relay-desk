#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

supports_node() {
  command -v node >/dev/null && command -v npm >/dev/null &&
    node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major>22 || (major===22 && minor>=16) ? 0 : 1)"
}
if ! supports_node; then
  for node_bin in "$HOME"/.nvm/versions/node/v*/bin(NOn); do
    export PATH="$node_bin:$PATH"
    if supports_node; then break; fi
  done
fi
if ! supports_node; then
  print -u2 'Node.js 22.16 以降と npm をインストールしてから、もう一度起動してください。'
  exit 1
fi

if [[ ! -r node_modules/openid-client/package.json ]]; then
  npm ci --omit=dev
fi
print 'ブラウザで http://localhost:4318/ を開いてください。終了は Control+C です。'
exec npm run demo
