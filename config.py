from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path


# This module is the single source of truth for repo-relative paths and
# high-level runtime defaults. Keep it intentionally small: only values that
# multiple modules need should live here.


def _is_project_root(path: Path) -> bool:
    required = (
        "__init__.py",
        "config.py",
        "helper.py",
        "core",
        "web",
        "gem5",
        "topologies",
    )
    return all((path / entry).exists() for entry in required)


def _discover_project_root() -> Path:
    current = Path(__file__).resolve().parent
    for candidate in (current, *current.parents):
        if _is_project_root(candidate):
            return candidate
    return current


def _is_gem5_root(path: Path) -> bool:
    return (
        (path / "configs" / "example" / "se.py").exists()
        and (path / "tests" / "test-progs").exists()
    )


def _discover_gem5_root(project_root: Path) -> Path:
    candidates = []

    cwd = Path.cwd().resolve()
    candidates.extend([cwd, *cwd.parents])

    project_parent = project_root.parent
    candidates.extend(
        [
            project_parent,
            project_parent / "gem5",
            project_root / "gem5",
        ]
    )

    seen = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        key = str(resolved)
        if key in seen:
            continue
        seen.add(key)
        if _is_gem5_root(resolved):
            return resolved
    return project_parent


def _discover_gem5_patch_root(project_root: Path, gem5_root: Path) -> Path:
    candidates = [
        project_root.parent / "gem5-pure",
        gem5_root.parent / "gem5-pure",
        gem5_root.parent / "gem5_clean",
        gem5_root.parent / "gem5-clean",
    ]
    seen = set()
    for candidate in candidates:
        resolved = candidate.resolve()
        key = str(resolved)
        if key in seen:
            continue
        seen.add(key)
        if _is_gem5_root(resolved):
            return resolved
    return candidates[0].resolve()


def _discover_gem5_bin(gem5_root: Path) -> Path:
    candidates = [
        gem5_root / "build" / "X86" / "gem5.opt",
        gem5_root / "build" / "X86" / "gem5.debug",
        gem5_root / "build" / "NULL" / "gem5.debug",
        gem5_root / "build" / "NULL" / "gem5.opt",
        gem5_root / "build" / "RISCV" / "gem5.opt",
        gem5_root / "build" / "ARM" / "gem5.opt",
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate.resolve()
    return candidates[0]


PROJECT_ROOT = _discover_project_root()
PACKAGE_ROOT = PROJECT_ROOT
DEFAULT_CONFIG_PATH = PROJECT_ROOT / "config.json"


def _resolve_config_path() -> Path:
    return Path(
        os.environ.get(
            "NETWORK_API_CONFIG_FILE",
            os.environ.get("NETWORK_API_SETTINGS_FILE", str(DEFAULT_CONFIG_PATH)),
        )
    )


CONFIG_PATH = _resolve_config_path()


def _load_settings() -> dict:
    config_path = CONFIG_PATH
    if not config_path.exists():
        return {}
    return json.loads(config_path.read_text())


_SETTINGS = _load_settings()
RAW_CONFIG = dict(_SETTINGS)


def _path_setting(name: str, default: Path) -> Path:
    raw = _SETTINGS.get(name)
    if not raw:
        return default
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = CONFIG_PATH.parent / path
    return path.resolve()


GEM5_ROOT = _path_setting("gem5_root", _discover_gem5_root(PROJECT_ROOT))

# Project exports and runtime outputs live under the package by default so the
# API + visualization layer can be moved outside any specific gem5 checkout.
OUTPUT_ROOT = _path_setting("output_root", PACKAGE_ROOT / "output")

WEB_STATIC_ROOT = PACKAGE_ROOT / "web" / "static"
EXAMPLES_ROOT = PACKAGE_ROOT / "examples"
EXAMPLE_PROJECTS_ROOT = EXAMPLES_ROOT / "projects"
EXAMPLE_CHIPLET_ROOT = EXAMPLES_ROOT / "chiplet"
GEM5_PACKAGE_ROOT = PACKAGE_ROOT / "gem5"
GEM5_RUNTIME_ROOT = GEM5_PACKAGE_ROOT / "runtime"
RUNTIME_TOPOLOGY_ROOT = GEM5_RUNTIME_ROOT / "topologies"
GEM5_CONFIGS_DIR = GEM5_ROOT / "configs"

DEFAULT_GEM5_BIN = _path_setting(
    "gem5_bin",
    _path_setting("default_gem5_bin", _discover_gem5_bin(GEM5_ROOT)),
)
DEFAULT_GEM5_BUILD = _SETTINGS.get(
    "gem5_build",
    _SETTINGS.get(
        "default_native_garnet_build",
        "scons build/NULL/gem5.debug PROTOCOL=Garnet_standalone",
    ),
)
DEFAULT_GEM5_PATCH_ROOT = _path_setting(
    "gem5_patch_root",
    _path_setting("default_gem5_patch_root", _discover_gem5_patch_root(PROJECT_ROOT, GEM5_ROOT)),
)
THREADS_BINARY = _path_setting(
    "threads_binary",
    GEM5_ROOT
    / "tests"
    / "test-progs"
    / "threads"
    / "bin"
    / "x86"
    / "linux"
    / "threads",
)
EXPORTED_NETWORK_RUNNER = GEM5_RUNTIME_ROOT / "run_exported_network.py"


FLIT_TRACE_FILENAME = "garnet_standalone_flit_trace.log"


@dataclass(frozen=True)
class TraceSettings:
    # The viewer and summarizer both assume 10k-tick buckets when identifying
    # the busiest interval in a run.
    busiest_interval_ticks: int = int(
        _SETTINGS.get("trace", {}).get("busiest_interval_ticks", 10_000)
    )
    # Focused mode samples a small subset of injected flits from the busiest
    # interval to keep the event list and playback manageable.
    focused_flit_limit: int = int(
        _SETTINGS.get("trace", {}).get("focused_flit_limit", 10)
    )
    # This is only the per-run basename; each run still writes to its own
    # output directory under OUTPUT_ROOT or an explicit gem5 -d target.
    flit_trace_filename: str = FLIT_TRACE_FILENAME


@dataclass(frozen=True)
class WebSettings:
    default_host: str = _SETTINGS.get("web", {}).get("default_host", "127.0.0.1")
    default_port: int = int(_SETTINGS.get("web", {}).get("default_port", 8000))


@dataclass(frozen=True)
class VisualizationSettings:
    # The browser-side trace UI currently uses the same focused flit count as
    # the Python trace summarizer.
    focused_flit_limit: int = int(
        _SETTINGS.get("visualization", {}).get("focused_flit_limit", 10)
    )
    # Default TCP port for the local web UI.
    ui_port: int = int(_SETTINGS.get("visualization", {}).get("ui_port", 8000))


TRACE_SETTINGS = TraceSettings()
WEB_SETTINGS = WebSettings()
VISUALIZATION_SETTINGS = VisualizationSettings()


def user_config_summary() -> dict:
    return {
        "project_root": str(PROJECT_ROOT),
        "config_path": str(CONFIG_PATH),
        "gem5_root": str(GEM5_ROOT),
        "gem5_patch_root": str(DEFAULT_GEM5_PATCH_ROOT),
        "output_root": str(OUTPUT_ROOT),
        "gem5_bin": str(DEFAULT_GEM5_BIN),
        "gem5_build": DEFAULT_GEM5_BUILD,
        "threads_binary": str(THREADS_BINARY),
        "web": {
            "default_host": WEB_SETTINGS.default_host,
            "default_port": WEB_SETTINGS.default_port,
        },
        "trace": {
            "busiest_interval_ticks": TRACE_SETTINGS.busiest_interval_ticks,
            "focused_flit_limit": TRACE_SETTINGS.focused_flit_limit,
            "flit_trace_filename": TRACE_SETTINGS.flit_trace_filename,
        },
        "visualization": {
            "focused_flit_limit": VISUALIZATION_SETTINGS.focused_flit_limit,
            "ui_port": VISUALIZATION_SETTINGS.ui_port,
        },
    }
