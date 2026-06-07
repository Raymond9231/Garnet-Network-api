#!/usr/bin/env python3

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, Optional

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))

from network_api_baseline.config import OUTPUT_ROOT, TRACE_SETTINGS
from network_api_baseline.core.flit_trace import build_visual_trace_bundle, visual_trace_bundle_path


RAW_UI_NAME = TRACE_SETTINGS.flit_trace_filename
VISUAL_UI_NAME = f"{Path(RAW_UI_NAME).stem}.visual.json"
DEFAULT_RAW_NAME = "garnet_flit_trace.log"


def _project_trace_token(project_name: str) -> str:
    parts = project_name.split("_", 2)
    if len(parts) == 3 and parts[0] == "kite" and parts[1].startswith("n"):
        return f"{parts[2]}__{parts[1]}"
    return project_name


def _published_run_name(project_name: str, run_label: str) -> str:
    return f"trace_{_project_trace_token(project_name)}__{run_label}"


def _ensure_removed(path: Path) -> None:
    if not path.exists():
        return
    if path.is_symlink() or path.is_file():
        path.unlink()
        return
    shutil.rmtree(path)


def _detect_raw_trace(run_source: Path) -> Path:
    if run_source.is_file():
        return run_source
    for name in (RAW_UI_NAME, DEFAULT_RAW_NAME):
        candidate = run_source / name
        if candidate.exists():
            return candidate
    raise ValueError(f"No flit trace log found in {run_source}")


def _detect_visual_trace(raw_trace: Path) -> Optional[Path]:
    candidates = [
        raw_trace.parent / VISUAL_UI_NAME,
        raw_trace.parent / f"{raw_trace.stem}.visual.json",
        visual_trace_bundle_path(raw_trace),
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def _project_visualization_path(project_name: str, output_root: Path) -> Path:
    return output_root / project_name / "visualization_topology.json"


def _copy_or_link(source: Path, destination: Path, copy_files: bool) -> None:
    if copy_files:
        shutil.copy2(source, destination)
    else:
        destination.symlink_to(source)


def publish_trace(
    project_name: str,
    source: Path,
    *,
    run_label: str = "",
    output_root: Path = OUTPUT_ROOT,
    copy_files: bool = False,
    force: bool = False,
) -> Path:
    project_dir = output_root / project_name
    if not (project_dir / "project.json").exists():
        raise ValueError(f"Project does not exist or is not API-loadable: {project_dir}")

    source = source.resolve()
    run_label = run_label or (source.parent.name if source.is_file() else source.name)
    published_name = _published_run_name(project_name, run_label)
    published_dir = output_root / published_name
    if published_dir.exists():
        if not force:
            raise ValueError(f"Published trace already exists: {published_dir}")
        _ensure_removed(published_dir)
    published_dir.mkdir(parents=True, exist_ok=True)

    raw_trace = _detect_raw_trace(source)
    bundle = _detect_visual_trace(raw_trace)
    if bundle is None:
        topology_path = _project_visualization_path(project_name, output_root)
        if not topology_path.exists():
            raise ValueError(f"Visualization topology missing for project '{project_name}'.")
        bundle = published_dir / VISUAL_UI_NAME
        build_visual_trace_bundle(
            raw_trace,
            topology_path=topology_path,
            output_path=bundle,
            run_name=run_label,
            metadata={},
        )

    raw_target = published_dir / RAW_UI_NAME
    bundle_target = published_dir / VISUAL_UI_NAME
    _copy_or_link(raw_trace, raw_target, copy_files)
    if bundle.resolve() != bundle_target.resolve() if bundle_target.exists() else True:
        if bundle_target.exists():
            bundle_target.unlink()
        _copy_or_link(bundle, bundle_target, copy_files)

    for extra_name in ("stats.txt", "config.ini", "config.json"):
        extra_source = raw_trace.parent / extra_name
        if extra_source.exists():
            _copy_or_link(extra_source, published_dir / extra_name, copy_files)

    manifest = {
        "project": project_name,
        "published_run": published_name,
        "source": str(source),
        "raw_trace": str(raw_trace),
        "visual_trace": str(bundle),
    }
    (published_dir / "trace_publish_manifest.json").write_text(json.dumps(manifest, indent=2))
    return published_dir


def delete_trace(
    project_name: str,
    *,
    run_label: str = "",
    published_name: str = "",
    output_root: Path = OUTPUT_ROOT,
) -> Path:
    target_name = published_name or _published_run_name(project_name, run_label)
    target = output_root / target_name
    if not target.exists():
        raise ValueError(f"Published trace does not exist: {target}")
    _ensure_removed(target)
    return target


def list_traces(project_name: str, *, output_root: Path = OUTPUT_ROOT) -> list[str]:
    prefix = f"trace_{_project_trace_token(project_name)}__"
    names = []
    if not output_root.exists():
        return names
    for child in sorted(output_root.iterdir()):
        if child.is_dir() and child.name.startswith(prefix):
            names.append(child.name)
    return names


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Publish or remove trace logs for a valid Network API project."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    add_parser = subparsers.add_parser("add", help="Publish a trace run for a project.")
    add_parser.add_argument("--project", required=True, help="Valid API project name.")
    add_parser.add_argument("--source", required=True, help="Run directory or raw trace log path.")
    add_parser.add_argument("--run-label", default="", help="Suffix label, e.g. ir_0.1500.")
    add_parser.add_argument("--output-root", default=str(OUTPUT_ROOT))
    add_parser.add_argument("--copy", action="store_true", help="Copy files instead of symlinking.")
    add_parser.add_argument("--force", action="store_true", help="Replace an existing published run.")

    delete_parser = subparsers.add_parser("delete", help="Remove a published trace run.")
    delete_parser.add_argument("--project", required=True, help="Valid API project name.")
    delete_parser.add_argument("--run-label", default="", help="Suffix label used when publishing.")
    delete_parser.add_argument("--published-name", default="", help="Exact published run directory name.")
    delete_parser.add_argument("--output-root", default=str(OUTPUT_ROOT))

    list_parser = subparsers.add_parser("list", help="List published traces for a project.")
    list_parser.add_argument("--project", required=True, help="Valid API project name.")
    list_parser.add_argument("--output-root", default=str(OUTPUT_ROOT))

    args = parser.parse_args()
    output_root = Path(args.output_root)

    if args.command == "add":
        result = publish_trace(
            args.project,
            Path(args.source),
            run_label=args.run_label,
            output_root=output_root,
            copy_files=args.copy,
            force=args.force,
        )
        print(result)
        return

    if args.command == "delete":
        result = delete_trace(
            args.project,
            run_label=args.run_label,
            published_name=args.published_name,
            output_root=output_root,
        )
        print(result)
        return

    for item in list_traces(args.project, output_root=output_root):
        print(item)


if __name__ == "__main__":
    main()
