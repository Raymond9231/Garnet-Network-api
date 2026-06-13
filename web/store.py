import json
import os
import shlex
import shutil
import subprocess
import importlib.util
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from network_api_baseline import ChipletSystem, dot, line, mesh, ring, star
from network_api_baseline.config import (
    DEFAULT_GEM5_BIN,
    DEFAULT_GEM5_PATCH_ROOT,
    EXPORTED_NETWORK_RUNNER,
    GEM5_RUNTIME_ROOT,
    GEM5_ROOT,
    OUTPUT_ROOT,
    TRACE_SETTINGS,
    THREADS_BINARY,
)
from network_api_baseline.core.flit_trace import (
    build_visual_trace_bundle,
    visual_trace_bundle_path,
)


TOPOLOGY_BUILDERS = {
    "dot": dot,
    "ring": ring,
    "line": line,
    "mesh": mesh,
    "star": star,
}

ROOT = GEM5_ROOT
PATCH_ROOT = DEFAULT_GEM5_PATCH_ROOT
M5OUT_ROOT = OUTPUT_ROOT
GEM5_BIN = DEFAULT_GEM5_BIN
EXPORTED_RUNNER = EXPORTED_NETWORK_RUNNER
GARNET_STANDALONE_RUNNER = GEM5_RUNTIME_ROOT / "garnet_standalone_trace.py"
PACKAGE_PARENT = Path(__file__).resolve().parents[2]
TESTING_GEM5_BIN = PATCH_ROOT / "build" / "NULL" / "gem5.debug"
TRACE_PATCH_MARKERS = {
    "src/mem/ruby/network/garnet/GarnetNetwork.py": (
        "flit_trace_enable = Param.Bool",
        "flit_trace_filename = Param.String",
    ),
    "src/mem/ruby/network/garnet/GarnetNetwork.hh": (
        "bool flitTraceEnabled() const",
        "OutputStream *m_flit_trace_stream;",
    ),
    "src/mem/ruby/network/garnet/GarnetNetwork.cc": (
        "m_flit_trace_enable = p.flit_trace_enable;",
        'os << "# tick event packet flit vnet vc src_router dest_router details\\n";',
        "logFlitEvent(",
    ),
}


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
        if topology_name == "dot":
            return TOPOLOGY_BUILDERS[topology_name](
                latency=latency, bandwidth=bandwidth
            )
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
        trace_patch = self.trace_patch_status()
        if self.project is None:
            return {
                "project": None,
                "warnings": {},
                "disconnected_chiplets": [],
                "saved_projects": projects,
                "project_dir": None,
                "trace_patch": trace_patch,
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
            "trace_patch": trace_patch,
        }

    def export(self) -> Dict[str, str]:
        return self.autosave()

    def trace_patch_status(self) -> Dict[str, Any]:
        missing_markers = []
        patch_root = PATCH_ROOT
        for relative_path, markers in TRACE_PATCH_MARKERS.items():
            source_path = patch_root / relative_path
            if not source_path.exists():
                missing_markers.append(f"{relative_path}: file not found")
                continue
            source_text = source_path.read_text(errors="ignore")
            for marker in markers:
                if marker not in source_text:
                    missing_markers.append(f"{relative_path}: missing '{marker}'")

        if not TESTING_GEM5_BIN.exists():
            missing_markers.append(f"missing testing binary: {TESTING_GEM5_BIN}")

        applied = not missing_markers
        message = (
            f"Native Garnet flit-trace patch detected in {patch_root}."
            if applied
            else (
                "Native Garnet flit-trace patch is missing from the active gem5 "
                f"patch root {patch_root}, or the patched standalone binary is missing. "
                "Apply/build the patch there before running testing."
            )
        )
        return {
            "applied": applied,
            "gem5_root": _posix(patch_root),
            "gem5_bin": _posix(TESTING_GEM5_BIN),
            "missing_markers": missing_markers,
            "message": message,
        }

    def validate_with_gem5(self) -> Dict[str, Any]:
        project = self.require_project()
        export = self.autosave()
        if not GEM5_BIN.exists():
            raise ValueError(f"gem5 binary not found: {GEM5_BIN}")
        if not THREADS_BINARY.exists():
            raise ValueError(f"Validation workload not found: {THREADS_BINARY}")

        run_dir = self._project_dir(project.name) / "gem5_validate"
        if run_dir.exists():
            shutil.rmtree(run_dir)
        run_dir.mkdir(parents=True, exist_ok=True)
        console_log = run_dir / "console.log"
        generated_python = export["generated_python"].replace("\\", "/")
        env = self._runtime_env(generated_python)

        if project.is_garnet_standalone():
            command = self._standalone_command(
                generated_python=generated_python,
                run_dir=run_dir,
            )
        else:
            if not EXPORTED_RUNNER.exists():
                raise ValueError(f"Exported runner not found: {EXPORTED_RUNNER}")
            command = [
                _posix(GEM5_BIN),
                "-d",
                _posix(run_dir),
                _posix(EXPORTED_RUNNER),
                "--network-config",
                generated_python,
                "--cmd",
                _posix(THREADS_BINARY),
            ]

        if os.name == "nt" and not project.is_garnet_standalone():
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
            env=env,
            cwd=_posix(ROOT),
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

    def run_testing(self) -> Dict[str, Any]:
        project = self.require_project()
        if not project.is_garnet_standalone():
            raise ValueError(
                "Testing runs are only available for Garnet_standalone projects."
            )
        if not project.testing:
            raise ValueError("Save a testing config before running.")

        trace_patch = self.trace_patch_status()
        if not trace_patch["applied"]:
            raise ValueError(trace_patch["message"])

        export = self.autosave()
        generated_python = export["generated_python"].replace("\\", "/")
        env = self._runtime_env(generated_python)
        testing = dict(project.testing)
        project._validate_testing_topology(testing)

        run_dir = self._project_dir(project.name) / "testing_runs" / self._testing_run_name(
            project.name, testing
        )
        run_dir.mkdir(parents=True, exist_ok=True)
        console_log = run_dir / "console.log"

        command = self._standalone_command(
            generated_python=generated_python,
            run_dir=run_dir,
            include_trace=True,
        )
        command.extend(self._testing_command_args(project, testing))

        result = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=300,
            env=env,
            cwd=_posix(PATCH_ROOT),
        )
        console_log.write_text(result.stdout)
        if result.returncode != 0:
            raise ValueError(
                "Testing run failed.\n"
                f"Run directory: {run_dir}\n"
                f"Console log: {console_log}\n\n"
                + "\n".join(result.stdout.splitlines()[-40:])
            )

        raw_trace_path = run_dir / TRACE_SETTINGS.flit_trace_filename
        visual_trace_path = visual_trace_bundle_path(raw_trace_path)
        if raw_trace_path.exists():
            build_visual_trace_bundle(
                raw_trace_path=raw_trace_path,
                topology_path=Path(export["visualization_topology"]),
                output_path=visual_trace_path,
                run_name=run_dir.name,
                metadata={
                    "project": project.name,
                    "testing": testing,
                },
            )
        if not raw_trace_path.exists() and not visual_trace_path.exists():
            raise ValueError(
                "Testing run completed but no trace was produced.\n"
                f"Run directory: {run_dir}\n"
                f"Console log: {console_log}\n\n"
                "The active gem5 binary may not include the native flit-trace patch."
            )

        return {
            "project_dir": export["project_dir"],
            "run_dir": _posix(run_dir),
            "console_log": _posix(console_log),
            "raw_trace_path": _posix(raw_trace_path),
            "visual_trace_path": _posix(visual_trace_path),
            "stdout_tail": "\n".join(result.stdout.splitlines()[-20:]),
            "testing_mode": testing.get("mode", "uniform_random"),
            "trace_patch": trace_patch,
        }

    def _project_dir(self, name: str) -> Path:
        return M5OUT_ROOT / name

    def _runtime_env(self, generated_python: str) -> Dict[str, str]:
        env = os.environ.copy()
        env["NETWORK_API_EXPORT_PATH"] = generated_python
        existing_pythonpath = env.get("PYTHONPATH", "")
        pythonpath_entries = [_posix(PACKAGE_PARENT)]
        if existing_pythonpath:
            pythonpath_entries.append(existing_pythonpath)
        env["PYTHONPATH"] = os.pathsep.join(pythonpath_entries)
        return env

    def _standalone_command(
        self,
        *,
        generated_python: str,
        run_dir: Path,
        include_trace: bool = False,
    ) -> List[str]:
        if not GARNET_STANDALONE_RUNNER.exists():
            raise ValueError(
                f"Garnet standalone runner not found: {GARNET_STANDALONE_RUNNER}"
            )
        counts = _load_network_endpoint_counts(generated_python)
        command = [
            _posix(TESTING_GEM5_BIN),
            "-d",
            _posix(run_dir),
            _posix(GARNET_STANDALONE_RUNNER),
            "--network",
            "garnet",
            "--topology",
            "ExportedNetwork",
            "--num-cpus",
            str(max(counts["l1"], 1)),
            "--num-dirs",
            str(max(counts["dir"], 1)),
            "--skip-ruby-mem-setup",
        ]
        if include_trace:
            command.extend(
                [
                    "--flit-trace-enable",
                    "--flit-trace-filename",
                    TRACE_SETTINGS.flit_trace_filename,
                ]
            )
        if os.name == "nt":
            shell_command = "cd {} && {}".format(
                shlex.quote(_posix(PATCH_ROOT)),
                " ".join(shlex.quote(part) for part in command),
            )
            return ["wsl.exe", "-d", "Ubuntu-20.04", "bash", "-lc", shell_command]
        return command

    def _testing_run_name(self, project_name: str, testing: Dict[str, Any]) -> str:
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        mode = testing.get("mode", "uniform_random")
        return f"{timestamp}_{project_name}_{mode}"

    def _testing_command_args(
        self, project: ChipletSystem, testing: Dict[str, Any]
    ) -> List[str]:
        mode = testing.get("mode", "uniform_random")
        if mode == "specified_src_dest":
            specified = testing.get("specified_src_dest", {})
            router_refs = project._testing_router_refs()
            router_index = {router_ref: index for index, router_ref in enumerate(router_refs)}
            src = str(specified.get("src", "")).strip()
            dest = str(specified.get("dest", "")).strip()
            num_flits = int(specified.get("num_flits", 1))
            send_interval = int(specified.get("send_interval", 1))
            interval_rate = min(1.0, 1.0 / max(send_interval, 1))
            runtime_ticks = max(
                100_000,
                num_flits * max(send_interval, 1) * 20_000,
            )
            return [
                "--synthetic",
                "uniform_random",
                "--single-sender-id",
                str(router_index[src]),
                "--single-dest-id",
                str(router_index[dest]),
                "--num-packets-max",
                str(num_flits),
                "--sim-cycles",
                str(runtime_ticks),
                "--abs-max-tick",
                str(runtime_ticks),
                "--injectionrate",
                str(interval_rate),
                "--precision",
                "6",
                "--inj-vnet",
                "0",
            ]

        uniform = testing.get("uniform_random", {})
        return [
            "--synthetic",
            "uniform_random",
            "--injectionrate",
            str(float(uniform.get("injection_rate", 0.1))),
            "--num-packets-max",
            str(int(uniform.get("max_packets_per_src", -1))),
            "--sim-cycles",
            str(int(uniform.get("max_ticks", 1000))),
        ]


def _load_network_endpoint_counts(config_path: str) -> Dict[str, int]:
    path = Path(config_path).resolve()
    spec = importlib.util.spec_from_file_location("network_api_validation_export", path)
    if spec is None or spec.loader is None:
        raise ValueError(f"Could not load exported network file: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    network = getattr(module, "network", None)
    if network is None:
        raise ValueError(f"Exported file does not define 'network': {path}")

    counts = {"l1": 0, "dir": 0}
    for endpoint in network.endpoints.values():
        endpoint_id = endpoint.id.lower()
        if endpoint_id.startswith("l1") or endpoint_id.startswith("testing_inject") or endpoint.endpoint_type == "inject":
            counts["l1"] += 1
        elif (
            endpoint_id.startswith(("dir", "mem", "testing_dir"))
            or endpoint.endpoint_type in {"memory", "dir"}
        ):
            counts["dir"] += 1
    return counts
