import json
import os
import shlex
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, Optional

from network_api_baseline import ChipletSystem, line, mesh, ring, star
from network_api_baseline.config import (
    DEFAULT_GEM5_BIN,
    EXPORTED_NETWORK_RUNNER,
    GEM5_ROOT,
    OUTPUT_ROOT,
    THREADS_BINARY,
)


TOPOLOGY_BUILDERS = {
    "ring": ring,
    "line": line,
    "mesh": mesh,
    "star": star,
}

ROOT = GEM5_ROOT
M5OUT_ROOT = OUTPUT_ROOT
GEM5_BIN = DEFAULT_GEM5_BIN
EXPORTED_RUNNER = EXPORTED_NETWORK_RUNNER


def _posix(path: Path) -> str:
    return str(path).replace("\\", "/")


class ProjectStore:
    def __init__(self) -> None:
        self.project: Optional[ChipletSystem] = None
        self.project_dir: Optional[Path] = None

    def create_project(
        self,
        name: str,
        backend: str = "simple",
        integration_mode: str = "ruby",
        default_link_latency: int = 2,
        default_router_latency: int = 1,
        default_bandwidth: int = 32,
        routing_algorithm: str = "weight-based",
        vcs_per_vnet: int = 4,
        ni_flit_size: int = 16,
    ) -> ChipletSystem:
        if (self._project_dir(name) / "project.json").exists():
            raise ValueError(
                f"Project '{name}' already exists. Load it or delete it first."
            )
        self.project = ChipletSystem(
            name=name,
            backend=backend,
            integration_mode=integration_mode,
            default_link_latency=default_link_latency,
            default_router_latency=default_router_latency,
            default_bandwidth=default_bandwidth,
            routing_algorithm=routing_algorithm,
            vcs_per_vnet=vcs_per_vnet,
            ni_flit_size=ni_flit_size,
        )
        self.project_dir = self._project_dir(name)
        self.autosave()
        return self.project

    def load_project(self, name: str) -> ChipletSystem:
        project_file = self._project_dir(name) / "project.json"
        if not project_file.exists():
            raise ValueError(f"Saved project '{name}' does not exist.")
        self.project = ChipletSystem.from_dict(json.loads(project_file.read_text()))
        self.project_dir = self._project_dir(name)
        return self.project

    def delete_project(self, name: str) -> None:
        path = self._project_dir(name)
        if not path.exists():
            raise ValueError(f"Saved project '{name}' does not exist.")
        shutil.rmtree(path)
        if self.project is not None and self.project.name == name:
            self.project = None
            self.project_dir = None

    def list_projects(self):
        M5OUT_ROOT.mkdir(parents=True, exist_ok=True)
        names = []
        for child in sorted(M5OUT_ROOT.iterdir()):
            if child.is_dir() and (child / "project.json").exists():
                names.append(child.name)
        return names

    def require_project(self) -> ChipletSystem:
        if self.project is None:
            raise ValueError("Create or load a project first.")
        return self.project

    def topology(
        self,
        topology_name: str,
        *,
        nodes: Optional[int] = None,
        length: Optional[int] = None,
        width: Optional[int] = None,
        latency: int,
        bandwidth: int,
    ):
        if topology_name not in TOPOLOGY_BUILDERS:
            raise ValueError(f"Unknown topology '{topology_name}'.")
        if topology_name == "mesh":
            if length is None or width is None:
                raise ValueError("mesh requires both length and width.")
            return TOPOLOGY_BUILDERS[topology_name](
                length, width, latency=latency, bandwidth=bandwidth
            )
        if nodes is None:
            raise ValueError(f"{topology_name} requires node count.")
        return TOPOLOGY_BUILDERS[topology_name](nodes, latency=latency, bandwidth=bandwidth)

    def delete_chiplet(self, chiplet_name: str):
        project = self.require_project()
        project.delete_chiplet(chiplet_name)
        return self.autosave()

    def autosave(self) -> Dict[str, str]:
        project = self.require_project()
        path = self._project_dir(project.name)
        path.mkdir(parents=True, exist_ok=True)
        json_path = project.save(path / "project.json")
        py_path = project.write_gem5_python(path / "generated_network.py")
        viz_path = project.write_visualization_topology_json(
            path / "visualization_topology.json"
        )
        self.project_dir = path
        return {
            "project_json": _posix(json_path),
            "generated_python": _posix(py_path),
            "visualization_topology": _posix(viz_path),
            "project_dir": _posix(path),
        }

    def state(self) -> Dict[str, Any]:
        projects = self.list_projects()
        if self.project is None:
            return {
                "project": None,
                "warnings": {},
                "disconnected_chiplets": [],
                "saved_projects": projects,
                "project_dir": None,
            }
        warnings = {
            chiplet_name: self.project.chiplet_warnings(chiplet_name)
            for chiplet_name in self.project.chiplets
        }
        system_warnings = self.project.system_warnings()
        if system_warnings:
            warnings["system"] = system_warnings
        return {
            "project": self.project.to_dict(),
            "warnings": warnings,
            "disconnected_chiplets": self.project.disconnected_chiplets(),
            "saved_projects": projects,
            "project_dir": _posix(self._project_dir(self.project.name)),
        }

    def export(self) -> Dict[str, str]:
        return self.autosave()

    def validate_with_gem5(self) -> Dict[str, Any]:
        project = self.require_project()
        export = self.autosave()
        if not GEM5_BIN.exists():
            raise ValueError(f"gem5 binary not found: {GEM5_BIN}")
        if not EXPORTED_RUNNER.exists():
            raise ValueError(f"Exported runner not found: {EXPORTED_RUNNER}")
        if not THREADS_BINARY.exists():
            raise ValueError(f"Validation workload not found: {THREADS_BINARY}")

        run_dir = self._project_dir(project.name) / "gem5_validate"
        if run_dir.exists():
            shutil.rmtree(run_dir)
        run_dir.mkdir(parents=True, exist_ok=True)
        console_log = run_dir / "console.log"

        command = [
            _posix(GEM5_BIN),
            "-d",
            _posix(run_dir),
            _posix(EXPORTED_RUNNER),
            "--network-config",
            export["generated_python"].replace("\\", "/"),
            "--cmd",
            _posix(THREADS_BINARY),
        ]

        if os.name == "nt":
            shell_command = "cd {} && {}".format(
                shlex.quote(_posix(ROOT)),
                " ".join(shlex.quote(part) for part in command),
            )
            command = ["wsl.exe", "-d", "Ubuntu-20.04", "bash", "-lc", shell_command]

        result = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=300,
        )
        console_log.write_text(result.stdout)
        if result.returncode != 0:
            raise ValueError(
                "gem5 validation failed.\n"
                f"Run directory: {run_dir}\n"
                f"Console log: {console_log}\n\n"
                + "\n".join(result.stdout.splitlines()[-40:])
            )

        return {
            "project_dir": export["project_dir"],
            "generated_python": export["generated_python"],
            "project_json": export["project_json"],
            "run_dir": _posix(run_dir),
            "console_log": _posix(console_log),
            "config_ini": _posix(run_dir / "config.ini"),
            "stats_txt": _posix(run_dir / "stats.txt"),
            "stdout_tail": "\n".join(result.stdout.splitlines()[-20:]),
        }

    def _project_dir(self, name: str) -> Path:
        return M5OUT_ROOT / name
