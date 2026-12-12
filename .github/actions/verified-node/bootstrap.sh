#!/usr/bin/env bash
set -euo pipefail

# Reviewed official release hashes, not hashes downloaded alongside executable code.
# https://nodejs.org/dist/v22.24.0/SHASUMS256.txt
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
case "${LLT_NODE_VERSION:-}" in
  22.24.0) digest=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 ;;
  24.24.0) digest=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  *) echo '::error::Unreviewed Node version requested'; exit 1 ;;
esac
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]]
[[ "${NODE_TLS_REJECT_UNAUTHORIZED:-1}" != 0 ]]
: "${RUNNER_TEMP:?}" "${GITHUB_PATH:?}"
toolchain_dir=$(mktemp -d "$RUNNER_TEMP/llt-node.XXXXXXXX")
archive="node-v${LLT_NODE_VERSION}-linux-x64.tar.xz"
curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --silent --show-error \
  --location --connect-timeout 20 --max-time 180 --retry 3 \
  "https://nodejs.org/dist/v${LLT_NODE_VERSION}/$archive" -o "$toolchain_dir/$archive"
printf '%s  %s\n' "$digest" "$toolchain_dir/$archive" | sha256sum --check --strict -
tar --extract --xz --file "$toolchain_dir/$archive" --directory "$toolchain_dir" \
  --no-same-owner --no-same-permissions
node_bin="$toolchain_dir/node-v${LLT_NODE_VERSION}-linux-x64/bin"
[[ "$("$node_bin/node" --version)" == "v$LLT_NODE_VERSION" ]]
printf '%s\n' "$node_bin" >> "$GITHUB_PATH"
echo "::notice::Using checksum-verified Node $LLT_NODE_VERSION under RUNNER_TEMP. No JavaScript action runtime is used or modified."
# The next workflow step runs the unchanged repository certificate-trust guard
# before any npm install, Firebase emulator, EAS command or application script.
