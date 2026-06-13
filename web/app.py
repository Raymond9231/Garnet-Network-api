import json
import argparse
import os
import shlex
import subprocess
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Dict
from urllib.parse import parse_qs, urlparse

from network_api_baseline.config import (
    OUTPUT_ROOT,
    TRACE_SETTINGS,
    WEB_SETTINGS,
    WEB_STATIC_ROOT,
)
from network_api_baseline.core.visualization import (
    chiplet_dot,
    flat_network_dot,
    system_dot,
    template_dot,
)
from network_api_baseline.core.flit_trace import (
    load_trace_payload,
    parse_flit_trace,
    summarize_flit_trace,
    visual_trace_bundle_path,
)
from manage_topology_trace_logs import delete_trace

from .store import ProjectStore


STATIC_ROOT = WEB_STATIC_ROOT
M5OUT_ROOT = OUTPUT_ROOT
STORE = ProjectStore()
TRACE_CACHE = {}


def _json_response(handler: BaseHTTPRequestHandler, status: int, payload):
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def _read_json(handler: BaseHTTPRequestHandler):
    length = int(handler.headers.get("Content-Length", "0"))
    if length == 0:
        return {}
    return json.loads(handler.rfile.read(length).decode("utf-8"))


def _topology_kwargs_from_payload(payload, default_latency: int, default_bandwidth: int):
    topology_name = payload["topology"]
    kwargs = {
        "topology_name": topology_name,
        "latency": int(payload.get("latency", default_latency)),
        "bandwidth": int(payload.get("bandwidth", default_bandwidth)),
    }
    if topology_name == "mesh":
        kwargs["length"] = int(payload["length"])
        kwargs["width"] = int(payload["width"])
    elif topology_name == "dot":
        pass
    else:
        kwargs["nodes"] = int(payload["nodes"])
    return kwargs


def _topology_kwargs_from_query(params, default_latency: int, default_bandwidth: int):
    topology_name = params["topology"][0]
    kwargs = {
        "topology_name": topology_name,
        "latency": int(params.get("latency", [default_latency])[0]),
        "bandwidth": int(params.get("bandwidth", [default_bandwidth])[0]),
    }
    if topology_name == "mesh":
        kwargs["length"] = int(params["length"][0])
        kwargs["width"] = int(params["width"][0])
    elif topology_name == "dot":
        pass
    else:
        kwargs["nodes"] = int(params["nodes"][0])
    return kwargs


def _dot_to_svg(dot_text: str) -> str:
    if os.name == "nt":
        command = ["wsl.exe", "-d", "Ubuntu-20.04", "bash", "-lc", "dot -Tsvg"]
    else:
        command = ["dot", "-Tsvg"]
    result = subprocess.run(
        command,
        input=dot_text,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=True,
    )
    return result.stdout


class AppHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            parsed = urlparse(self.path)
            if parsed.path == "/":
                return self._serve_static("index.html", "text/html; charset=utf-8")
            if parsed.path == "/app.js":
                return self._serve_static(
                    "app.js", "application/javascript; charset=utf-8"
                )
            if parsed.path == "/style.css":
                return self._serve_static("style.css", "text/css; charset=utf-8")
            if parsed.path == "/trace_demo":
                return self._serve_static(
                    "trace_demo.html", "text/html; charset=utf-8"
                )
            if parsed.path == "/trace_demo.js":
                return self._serve_static(
                    "trace_demo.js", "application/javascript; charset=utf-8"
                )
            if parsed.path == "/api/state":
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if parsed.path == "/api/projects":
                return _json_response(
                    self, HTTPStatus.OK, {"projects": STORE.list_projects()}
                )
            if parsed.path == "/api/trace-runs":
                params = parse_qs(parsed.query)
                project_name = params.get("project", [""])[0]
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {
                        "runs": _list_trace_runs(project_name),
                        "entries": _describe_trace_runs(project_name),
                    },
                )
            if parsed.path == "/api/topologies":
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {
                        "topologies": [
                            {"name": "dot", "params": ["latency", "bandwidth"]},
                            {"name": "ring", "params": ["nodes", "latency", "bandwidth"]},
                            {"name": "line", "params": ["nodes", "latency", "bandwidth"]},
                            {"name": "mesh", "params": ["length", "width", "latency", "bandwidth"]},
                            {"name": "star", "params": ["nodes", "latency", "bandwidth"]},
                        ]
                    },
                )
            if parsed.path == "/api/extension-preview":
                return self._extension_preview(parsed.query)
            if parsed.path == "/api/template-preview":
                return self._template_preview(parsed.query)
            if parsed.path == "/api/chiplet-svg":
                return self._chiplet_svg(parsed.query)
            if parsed.path == "/api/system-svg":
                return self._system_svg()
            if parsed.path == "/api/template-svg":
                return self._template_svg(parsed.query)
            if parsed.path == "/api/flat-svg":
                return self._flat_svg()
            if parsed.path == "/api/trace-demo":
                return self._trace_demo(parsed.query)
            if parsed.path == "/api/project-visualization-topology":
                return self._project_visualization_topology(parsed.query)
            return _json_response(
                self, HTTPStatus.NOT_FOUND, {"error": f"Unknown path {parsed.path}"}
            )
        except Exception as exc:
            return _json_response(
                self,
                HTTPStatus.BAD_REQUEST,
                {"error": str(exc)},
            )

    def do_POST(self):
        try:
            payload = _read_json(self)
            if self.path == "/api/project":
                project = STORE.create_project(
                    name=payload["name"],
                    backend=payload.get("backend") or "simple",
                    integration_mode=payload.get("integration_mode") or "ruby",
                    default_link_latency=int(payload.get("default_link_latency", 2)),
                    default_router_latency=int(
                        payload.get("default_router_latency", 1)
                    ),
                    default_bandwidth=int(payload.get("default_bandwidth", 32)),
                    routing_algorithm=payload.get("routing_algorithm")
                    or "weight-based",
                    vcs_per_vnet=int(payload.get("vcs_per_vnet", 4)),
                    ni_flit_size=int(payload.get("ni_flit_size", 16)),
                )
                return _json_response(
                    self, HTTPStatus.OK, {"project": project.to_dict()}
                )
            if self.path == "/api/project/load":
                project = STORE.load_project(payload["name"])
                return _json_response(
                    self, HTTPStatus.OK, {"project": project.to_dict(), "state": STORE.state()}
                )
            if self.path == "/api/project/testing":
                project = STORE.require_project()
                testing = project.configure_testing(
                    mode=payload.get("mode", "uniform_random"),
                    injection_rate=float(payload.get("injection_rate", 0.1)),
                    max_packets_per_src=int(payload.get("max_packets_per_src", -1)),
                    max_ticks=int(payload.get("max_ticks", 1000)),
                    src=payload.get("src", ""),
                    dest=payload.get("dest", ""),
                    num_flits=int(payload.get("num_flits", 1)),
                    send_interval=int(payload.get("send_interval", 1)),
                )
                autosave = STORE.autosave()
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {"testing": testing, "autosave": autosave, "state": STORE.state()},
                )
            if self.path == "/api/project/testing/run":
                project = STORE.require_project()
                if payload:
                    project.configure_testing(
                        mode=payload.get("mode", "uniform_random"),
                        injection_rate=float(payload.get("injection_rate", 0.1)),
                        max_packets_per_src=int(payload.get("max_packets_per_src", -1)),
                        max_ticks=int(payload.get("max_ticks", 1000)),
                        src=payload.get("src", ""),
                        dest=payload.get("dest", ""),
                        num_flits=int(payload.get("num_flits", 1)),
                        send_interval=int(payload.get("send_interval", 1)),
                    )
                    STORE.autosave()
                run = STORE.run_testing()
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {
                        "message": (
                            "Testing run completed.\n"
                            f"Run directory: {run['run_dir']}\n"
                            f"Console log: {run['console_log']}\n"
                            f"Raw trace: {run['raw_trace_path']}\n"
                            f"Visual trace: {run['visual_trace_path']}"
                        ),
                        "run": run,
                        "trace_entries": _describe_trace_runs(project.name),
                        "state": STORE.state(),
                    },
                )
            if self.path == "/api/trace-run/delete":
                deleted = _delete_trace_reference(
                    payload.get("run", ""),
                    payload.get("project", ""),
                )
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {
                        "deleted": deleted,
                        "entries": _describe_trace_runs(payload.get("project", "")),
                    },
                )
            if self.path == "/api/project/import-chiplet-spec":
                project = STORE.require_project()
                spec = project.import_chiplet_spec(payload["path"])
                autosave = STORE.autosave()
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {
                        "spec": {
                            "chiplets": {
                                name: {
                                    "l1": constraint.l1_count,
                                    "l2": constraint.l2_count,
                                    "dir": constraint.dir_count,
                                    "metadata": constraint.metadata,
                                }
                                for name, constraint in spec.chiplets.items()
                            },
                            "interconnections": spec.allowed_interconnections,
                            "metadata": spec.metadata,
                        },
                        "autosave": autosave,
                        "state": STORE.state(),
                    },
                )
            if self.path == "/api/project/delete":
                STORE.delete_project(payload["name"])
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/chiplets/delete":
                STORE.delete_chiplet(payload["chiplet_name"])
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/chiplets/create":
                project = STORE.require_project()
                topology = STORE.topology(
                    **_topology_kwargs_from_payload(
                        payload,
                        project.default_link_latency,
                        project.default_bandwidth,
                    )
                )
                chiplet = project.create_chiplet(
                    payload["chiplet_name"],
                    topology,
                    role=payload.get("network_role", "chiplet"),
                )
                autosave = STORE.autosave()
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {"chiplet": chiplet.to_dict(), "autosave": autosave, "state": STORE.state()},
                )
            if self.path == "/api/chiplets/attach":
                project = STORE.require_project()
                routers = payload["routers"]
                if isinstance(routers, str):
                    routers = [item.strip() for item in routers.split(",") if item.strip()]
                if not routers:
                    raise ValueError("Provide at least one router.")
                target = routers[0] if len(routers) == 1 else routers
                project.attach_endpoint(
                    payload["chiplet_name"],
                    payload["endpoint_name"],
                    target,
                    endpoint_type=payload["endpoint_type"],
                )
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/chiplets/reset-endpoints":
                project = STORE.require_project()
                project.reset_chiplet_endpoints(payload["chiplet_name"])
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/chiplets/add-structure":
                project = STORE.require_project()
                topology = STORE.topology(
                    **_topology_kwargs_from_payload(
                        payload,
                        project.default_link_latency,
                        project.default_bandwidth,
                    )
                )
                mapping = project.add_structure_to_chiplet(
                    payload["chiplet_name"],
                    topology,
                    connections=_parse_connections(payload.get("connections", "")),
                    bridge_latency=int(
                        payload.get("bridge_latency", project.default_link_latency)
                    ),
                    bridge_bandwidth=int(
                        payload.get("bridge_bandwidth", project.default_bandwidth)
                    ),
                    bridge_weight=int(payload.get("bridge_weight", 1)),
                )
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, {"mapping": mapping, "state": STORE.state()})
            if self.path == "/api/interconnect":
                project = STORE.require_project()
                project.connect_chiplets(
                    payload["left_chiplet"],
                    payload["left_router"],
                    payload["right_chiplet"],
                    payload["right_router"],
                    latency=int(payload.get("latency", project.default_link_latency)),
                    bandwidth=int(payload.get("bandwidth", project.default_bandwidth)),
                    weight=int(payload.get("weight", 1)),
                )
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/intraconnect":
                project = STORE.require_project()
                project.connect_within_chiplet(
                    payload["chiplet_name"],
                    payload["left_router"],
                    payload["right_router"],
                    latency=int(payload.get("latency", project.default_link_latency)),
                    bandwidth=int(payload.get("bandwidth", project.default_bandwidth)),
                    weight=int(payload.get("weight", 1)),
                )
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/links/update":
                project = STORE.require_project()
                link = project.update_link(
                    payload["link_id"],
                    latency=int(payload["latency"]) if "latency" in payload else None,
                    bandwidth=(
                        int(payload["bandwidth"])
                        if "bandwidth" in payload
                        else None
                    ),
                    weight=int(payload["weight"]) if "weight" in payload else None,
                )
                STORE.autosave()
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {"link": link.to_dict(), "state": STORE.state()},
                )
            if self.path == "/api/stacks/create":
                project = STORE.require_project()
                networks = payload.get("networks", [])
                if isinstance(networks, str):
                    networks = [item.strip() for item in networks.split(",") if item.strip()]
                replace_stack_name = payload.get("replace_stack_name")
                if replace_stack_name and replace_stack_name != payload["stack_name"]:
                    project.clear_stack(replace_stack_name)
                project.create_stack(payload["stack_name"], networks)
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/stacks/clear":
                project = STORE.require_project()
                project.clear_stack(payload["stack_name"])
                STORE.autosave()
                return _json_response(self, HTTPStatus.OK, STORE.state())
            if self.path == "/api/validate":
                project = STORE.require_project()
                project.validate()
                gem5_run = STORE.validate_with_gem5()
                return _json_response(
                    self,
                    HTTPStatus.OK,
                    {
                        "message": (
                            "Validation passed.\n"
                            "gem5 runtime check completed successfully.\n"
                            f"Run directory: {gem5_run['run_dir']}\n"
                            f"Console log: {gem5_run['console_log']}\n"
                            f"Config: {gem5_run['config_ini']}\n"
                            f"Stats: {gem5_run['stats_txt']}"
                        ),
                        "state": STORE.state(),
                        "system_dot": system_dot(project),
                        "gem5_preview": project.to_flat_network().to_dict(),
                        "gem5_run": gem5_run,
                    },
                )
            if self.path == "/api/export":
                result = STORE.export()
                return _json_response(self, HTTPStatus.OK, result)
            return _json_response(
                self, HTTPStatus.NOT_FOUND, {"error": f"Unknown path {self.path}"}
            )
        except Exception as exc:
            return _json_response(
                self,
                HTTPStatus.BAD_REQUEST,
                {"error": str(exc)},
            )

    def log_message(self, format, *args):
        return

    def _serve_static(self, filename: str, content_type: str):
        body = (STATIC_ROOT / filename).read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _extension_preview(self, query: str):
        params = parse_qs(query)
        project = STORE.require_project()
        topology = STORE.topology(
            **_topology_kwargs_from_query(
                params,
                project.default_link_latency,
                project.default_bandwidth,
            )
        )
        chiplet_name = params["chiplet"][0]
        preview = project.extension_preview(chiplet_name, topology)
        preview["existing_dot"] = chiplet_dot(project, chiplet_name)
        preview["addition_dot"] = template_dot(topology)
        preview["existing_svg"] = _dot_to_svg(preview["existing_dot"])
        preview["addition_svg"] = _dot_to_svg(preview["addition_dot"])
        return _json_response(self, HTTPStatus.OK, preview)

    def _template_preview(self, query: str):
        params = parse_qs(query)
        project = STORE.require_project()
        topology = STORE.topology(
            **_topology_kwargs_from_query(
                params,
                project.default_link_latency,
                project.default_bandwidth,
            )
        )
        return _json_response(
            self,
            HTTPStatus.OK,
            {
                "template": topology.to_dict(),
                "dot": template_dot(topology),
                "svg": _dot_to_svg(template_dot(topology)),
            },
        )

    def _chiplet_svg(self, query: str):
        params = parse_qs(query)
        project = STORE.require_project()
        chiplet_name = params["chiplet"][0]
        svg = _dot_to_svg(chiplet_dot(project, chiplet_name))
        return _json_response(self, HTTPStatus.OK, {"svg": svg})

    def _system_svg(self):
        project = STORE.require_project()
        svg = _dot_to_svg(system_dot(project))
        return _json_response(self, HTTPStatus.OK, {"svg": svg})

    def _template_svg(self, query: str):
        params = parse_qs(query)
        project = STORE.require_project()
        topology = STORE.topology(
            **_topology_kwargs_from_query(
                params,
                project.default_link_latency,
                project.default_bandwidth,
            )
        )
        svg = _dot_to_svg(template_dot(topology))
        return _json_response(self, HTTPStatus.OK, {"svg": svg})

    def _flat_svg(self):
        project = STORE.require_project()
        svg = _dot_to_svg(flat_network_dot(project.to_flat_network()))
        return _json_response(self, HTTPStatus.OK, {"svg": svg})

    def _trace_demo(self, query: str):
        params = parse_qs(query)
        project_name = params.get("project", [""])[0]
        run_name = params.get("run", ["garnet_mesh_4x4_two_flits"])[0]
        mode = params.get("mode", ["focused"])[0]
        selected_path = _resolve_trace_reference(run_name, project_name)
        trace_path = selected_path
        if not selected_path.exists():
            raise FileNotFoundError(f"Trace not found: {trace_path}")
        cache_key = (
            str(selected_path),
            selected_path.stat().st_mtime_ns,
            selected_path.stat().st_size,
        )
        cached = TRACE_CACHE.get(cache_key)
        if cached is None:
            payload = load_trace_payload(selected_path)
            events = payload.get("events")
            summary = payload.get("summary")
            if events is None or summary is None:
                parsed_events = parse_flit_trace(selected_path)
                events = [event.to_dict() for event in parsed_events]
                summary = summarize_flit_trace(parsed_events)
            cached = {
                "summary": summary,
                "events": events,
                "topology": payload.get("topology"),
                "metadata": payload.get("metadata", {}),
                "trace_source": payload.get("source_trace_path", str(trace_path)),
            }
            TRACE_CACHE.clear()
            TRACE_CACHE[cache_key] = cached
        events = cached["events"]
        if mode == "focused":
            sampled = set(cached["summary"].get("sampled_flits", []))
            events = [event for event in events if event.get("flit_key") in sampled]
        elif mode != "overall":
            raise ValueError("Trace mode must be 'focused' or 'overall'.")
        return _json_response(
            self,
            HTTPStatus.OK,
            {
                "run_name": run_name,
                "mode": mode,
                "trace_path": str(selected_path),
                "source_trace_path": cached.get("trace_source", str(trace_path)),
                "summary": cached["summary"],
                "events": events,
                "topology": cached.get("topology"),
                "metadata": cached.get("metadata", {}),
                "mesh_rows": 4,
                "mesh_cols": 4,
            },
        )

    def _project_visualization_topology(self, query: str):
        params = parse_qs(query)
        project_name = params.get("project", [""])[0]
        if not project_name:
            raise ValueError("Missing project name.")
        path = M5OUT_ROOT / project_name / "visualization_topology.json"
        if not path.exists():
            raise FileNotFoundError(f"Visualization topology not found: {path}")
        return _json_response(
            self,
            HTTPStatus.OK,
            {
                "project": project_name,
                "path": str(path),
                "topology": json.loads(path.read_text()),
            },
        )


def _parse_connections(raw: str):
    pairs = []
    for line in raw.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        existing, new = stripped.split()
        pairs.append((existing, new))
    return pairs


def _project_trace_tokens(project_name: str):
    tokens = set()
    if not project_name:
        return tokens
    tokens.add(project_name)
    if project_name.startswith("kite_n"):
        parts = project_name.split("_", 2)
        if len(parts) == 3 and parts[1].startswith("n"):
            n_value = parts[1][1:]
            family = parts[2]
            tokens.add(f"{family}__n{n_value}")
            tokens.add(f"trace_{family}__n{n_value}")
    path = M5OUT_ROOT / project_name / "visualization_topology.json"
    if path.exists():
        try:
            payload = json.loads(path.read_text())
            metadata_project = payload.get("metadata", {}).get("project")
            if metadata_project:
                tokens.add(metadata_project)
        except Exception:
            pass
    return {token for token in tokens if token}


def _trace_run_matches_project(run_dir: Path, project_name: str):
    if not project_name:
        return True
    if run_dir.parent == M5OUT_ROOT / project_name:
        return True
    run_name = run_dir.name
    for token in _project_trace_tokens(project_name):
        if token in run_name:
            return True
    return False


def _list_trace_runs(project_name: str = ""):
    runs = []
    seen = set()
    if not M5OUT_ROOT.exists():
        return runs
    if project_name:
        project_dir = M5OUT_ROOT / project_name
        if project_dir.exists():
            for candidate in _project_trace_files(project_dir):
                rel_path = candidate.relative_to(project_dir).as_posix()
                ref = f"project::{rel_path}"
                if ref not in seen:
                    seen.add(ref)
                    runs.append(ref)
    for child in sorted(M5OUT_ROOT.iterdir()):
        if not child.is_dir():
            continue
        trace_path = child / TRACE_SETTINGS.flit_trace_filename
        if not _trace_run_matches_project(child, project_name):
            continue
        if trace_path.exists() or visual_trace_bundle_path(trace_path).exists():
            ref = f"run::{child.name}"
            if ref not in seen:
                seen.add(ref)
                runs.append(ref)
    return runs


def _describe_trace_runs(project_name: str = ""):
    topology_routers = _project_router_ids(project_name)
    entries = []
    for ref in _list_trace_runs(project_name):
        try:
            path = _resolve_trace_reference(ref, project_name)
            payload = load_trace_payload(path)
            routers = set(payload.get("summary", {}).get("routers", []))
            unknown = sorted(router for router in routers if topology_routers and router not in topology_routers)
            status = "ok"
            message = "Trace matches the selected topology."
            if not topology_routers:
                status = "warn"
                message = "Project visualization topology is missing; compatibility is not verified."
            elif unknown:
                status = "warn"
                message = "Trace format is readable, but router IDs do not fully match this topology."
            entries.append(
                {
                    "ref": ref,
                    "label": _trace_reference_label(ref),
                    "status": status,
                    "message": message,
                    "path": str(path),
                    "source_kind": "project" if ref.startswith("project::") else "published",
                    "unknown_routers": unknown,
                }
            )
        except Exception as exc:
            entries.append(
                {
                    "ref": ref,
                    "label": _trace_reference_label(ref),
                    "status": "error",
                    "message": str(exc),
                    "path": "",
                    "source_kind": "project" if ref.startswith("project::") else "published",
                    "unknown_routers": [],
                }
            )
    return entries


def _project_router_ids(project_name: str) -> set:
    if not project_name:
        return set()
    path = M5OUT_ROOT / project_name / "visualization_topology.json"
    if not path.exists():
        return set()
    payload = json.loads(path.read_text())
    return {str(router.get("id", "")) for router in payload.get("routers", []) if router.get("id")}


def _trace_reference_label(ref: str) -> str:
    if ref.startswith("project::"):
        return ref.split("::", 1)[1]
    if ref.startswith("run::"):
        return ref.split("::", 1)[1]
    return ref


def _project_trace_files(project_dir: Path):
    allowed_suffixes = {".log", ".txt", ".json"}
    bundled_raw_names = {}
    for raw_suffix in (".log", ".txt"):
        for candidate in project_dir.rglob(f"*{raw_suffix}"):
            if candidate.is_file():
                bundled_raw_names[candidate.stem] = candidate
    for candidate in sorted(project_dir.rglob("*")):
        if not candidate.is_file():
            continue
        if candidate.name in {"visualization_topology.json", "project.json"}:
            continue
        if candidate.name.endswith(".visual.json"):
            raw_candidate = bundled_raw_names.get(candidate.name[: -len(".visual.json")])
            if raw_candidate and raw_candidate.exists():
                continue
            yield candidate
            continue
        if (
            candidate.suffix.lower() in allowed_suffixes
            and "trace" in candidate.name.lower()
        ):
            yield candidate


def _resolve_trace_reference(run_name: str, project_name: str = "") -> Path:
    if run_name.startswith("project::"):
        if not project_name:
            raise ValueError("A project must be selected for project-local traces.")
        project_dir = M5OUT_ROOT / project_name
        candidate = (project_dir / run_name.split("::", 1)[1]).resolve()
        if project_dir.resolve() not in candidate.parents and candidate != project_dir.resolve():
            raise ValueError("Trace path escapes the selected project directory.")
        return candidate
    if run_name.startswith("run::"):
        run_name = run_name.split("::", 1)[1]
    trace_path = M5OUT_ROOT / run_name / TRACE_SETTINGS.flit_trace_filename
    bundle_path = visual_trace_bundle_path(trace_path)
    return bundle_path if bundle_path.exists() else trace_path


def _delete_trace_reference(run_name: str, project_name: str = "") -> Dict[str, str]:
    if run_name.startswith("project::"):
        if not project_name:
            raise ValueError("A project must be selected for project-local trace deletion.")
        project_dir = (M5OUT_ROOT / project_name).resolve()
        target = _resolve_trace_reference(run_name, project_name).resolve()
        if project_dir not in target.parents:
            raise ValueError("Trace path escapes the selected project directory.")
        deleted = []
        candidates = [target]
        if target.suffix in {".log", ".txt"}:
            bundle_candidate = visual_trace_bundle_path(target)
            if bundle_candidate.exists():
                candidates.append(bundle_candidate)
        elif target.name.endswith(".visual.json"):
            stem = target.name[: -len(".visual.json")]
            for raw_suffix in (".log", ".txt"):
                raw_candidate = target.with_name(f"{stem}{raw_suffix}")
                if raw_candidate.exists():
                    candidates.append(raw_candidate)
        for path in candidates:
            if path.exists():
                path.unlink()
                deleted.append(path)
        return {"run": run_name, "deleted": ", ".join(str(path) for path in deleted)}
    if run_name.startswith("run::"):
        published_name = run_name.split("::", 1)[1]
        delete_trace(project_name, published_name=published_name, output_root=M5OUT_ROOT)
        return {"run": run_name, "deleted": str(M5OUT_ROOT / published_name)}
    raise ValueError(f"Unknown trace reference '{run_name}'.")


def run(host: str = WEB_SETTINGS.default_host, port: int = WEB_SETTINGS.default_port):
    ThreadingHTTPServer.allow_reuse_address = True
    server = ThreadingHTTPServer((host, port), AppHandler)
    print(f"Network API web UI: http://{host}:{port}")
    server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default=WEB_SETTINGS.default_host)
    parser.add_argument("--port", type=int, default=WEB_SETTINGS.default_port)
    args = parser.parse_args()
    run(host=args.host, port=args.port)
