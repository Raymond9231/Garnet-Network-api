#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATCH_FILE="${SCRIPT_DIR}/native_garnet_flit_trace.patch"
CONFIG_FILE="${NETWORK_API_CONFIG_FILE:-${NETWORK_API_SETTINGS_FILE:-${SCRIPT_DIR}/../config.json}}"

default_target_root() {
    python3 - <<'PY' "${CONFIG_FILE}"
import json
import pathlib
import sys
config = pathlib.Path(sys.argv[1])
if config.exists():
    data = json.loads(config.read_text())
    print(
        data.get(
            "gem5_patch_root",
            data.get("gem5_root", str(pathlib.Path.home() / "gem5-pure")),
        )
    )
else:
    print(pathlib.Path.home() / "gem5-pure")
PY
}

TARGET_ROOT="${1:-$(default_target_root)}"

if [[ ! -d "${TARGET_ROOT}" ]]; then
    echo "Target gem5 tree not found: ${TARGET_ROOT}" >&2
    exit 1
fi

if [[ ! -f "${PATCH_FILE}" ]]; then
    echo "Patch file not found: ${PATCH_FILE}" >&2
    exit 1
fi

if git -C "${TARGET_ROOT}" apply --check "${PATCH_FILE}" >/dev/null 2>&1; then
    git -C "${TARGET_ROOT}" apply "${PATCH_FILE}"
    echo "Applied native Garnet flit trace patch to ${TARGET_ROOT}"
    echo "Compile with:"
    python3 - <<'PY' "${CONFIG_FILE}" "${TARGET_ROOT}"
import json
import pathlib
import sys
config = pathlib.Path(sys.argv[1])
target = sys.argv[2]
build = "scons build/NULL/gem5.debug PROTOCOL=Garnet_standalone"
if config.exists():
    build = json.loads(config.read_text()).get("gem5_build", build)
print(f"  cd {target} && {build}")
PY
    exit 0
fi

if git -C "${TARGET_ROOT}" apply -R --check "${PATCH_FILE}" >/dev/null 2>&1; then
    echo "Patch already appears to be applied in ${TARGET_ROOT}" >&2
    exit 0
fi

echo "Patch cannot be applied cleanly to ${TARGET_ROOT}" >&2
exit 1
