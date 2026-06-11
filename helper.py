from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

from network_api_baseline.config import (
    CONFIG_PATH,
    DEFAULT_GEM5_PATCH_ROOT,
    EXPORTED_NETWORK_RUNNER,
    OUTPUT_ROOT,
    WEB_SETTINGS,
    user_config_summary,
)
from network_api_baseline.web.app import run as run_web_app


PATCH_DIR = Path(__file__).resolve().parent / "patches"
APPLY_SCRIPT = PATCH_DIR / "apply_native_garnet_flit_trace.sh"
REMOVE_SCRIPT = PATCH_DIR / "remove_native_garnet_flit_trace.sh"


CONFIG_HELP = """\
config.json keys:
  gem5_root
    Runtime gem5 checkout used for configs, binaries, and workloads.
    Optional when gem5 can be auto-detected from a common nearby layout.
  gem5_patch_root
    Clean gem5 checkout used by --patch and --unpatch.
    Optional when a nearby gem5-pure-style checkout can be auto-detected.
  output_root
    Root directory for saved projects, generated configs, traces, and validation runs.
  gem5_bin
    gem5 executable used by validation and runtime helpers.
    Optional when a common build output can be auto-detected.
  gem5_build
    Recommended build command printed after patching.
  threads_binary
    Validation workload binary used by the web/API validation path.
  web.default_host / web.default_port
    Default bind address and port for --launch.
  trace.busiest_interval_ticks / trace.focused_flit_limit
    Trace summarization defaults.
  visualization.focused_flit_limit / visualization.ui_port
    Browser visualization defaults.

Relative paths in config.json are resolved relative to the config file location.
"""


def _run_patch_script(script: Path, target_root: Path | None) -> int:
    command = ["bash", str(script)]
    if target_root is not None:
        command.append(str(target_root))
    completed = subprocess.run(command)
    return completed.returncode


def _print_config() -> None:
    summary = user_config_summary()
    print(json.dumps(summary, indent=2))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Helper entry point for the network API package.",
        epilog=CONFIG_HELP,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    action = parser.add_mutually_exclusive_group()
    action.add_argument(
        "--patch",
        action="store_true",
        help="Apply the native Garnet flit-trace patch to gem5_patch_root.",
    )
    action.add_argument(
        "--unpatch",
        action="store_true",
        help="Remove the native Garnet flit-trace patch from gem5_patch_root.",
    )
    action.add_argument(
        "--launch",
        action="store_true",
        help="Launch the local web UI using the configured host and port.",
    )
    action.add_argument(
        "--show-config",
        action="store_true",
        help="Print the resolved configuration values and exit.",
    )
    parser.add_argument(
        "--target-root",
        type=Path,
        help="Optional override target for --patch or --unpatch.",
    )
    parser.add_argument(
        "--host",
        default=WEB_SETTINGS.default_host,
        help="Host override for --launch.",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=WEB_SETTINGS.default_port,
        help="Port override for --launch.",
    )

    args = parser.parse_args(argv)

    if args.show_config:
        _print_config()
        return 0
    if args.patch:
        return _run_patch_script(APPLY_SCRIPT, args.target_root)
    if args.unpatch:
        return _run_patch_script(REMOVE_SCRIPT, args.target_root)
    if args.launch:
        print(f"Using config file: {CONFIG_PATH}")
        print(f"Output root: {OUTPUT_ROOT}")
        print(f"Exported runner: {EXPORTED_NETWORK_RUNNER}")
        run_web_app(host=args.host, port=args.port)
        return 0

    parser.print_help()
    print()
    print(f"Default patch target: {DEFAULT_GEM5_PATCH_ROOT}")
    print(f"Config file: {CONFIG_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
