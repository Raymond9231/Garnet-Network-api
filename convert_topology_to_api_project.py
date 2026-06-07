#!/usr/bin/env python3

from __future__ import annotations

import argparse
import importlib.util
import json
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, Optional

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))

from network_api_baseline.config import OUTPUT_ROOT
from network_api_baseline.core.project import ChipletSystem
from network_api_baseline.core.types import Chiplet, EndpointSpec, LinkSpec, RouterSpec


def _load_network_module(path: Path):
    spec = importlib.util.spec_from_file_location("api_import_network", path)
    if spec is None or spec.loader is None:
        raise ValueError(f"Could not import topology python file: {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    network = getattr(module, "network", None)
    if network is None:
        raise ValueError(f"{path} does not define a top-level 'network' object.")
    return network


def _visualization_from_network(network) -> Dict[str, Any]:
    routers = []
    links = []
    chiplets: Dict[str, Dict[str, Any]] = {}
    router_to_chiplet: Dict[str, str] = {}

    for router_id, router in network.routers.items():
        metadata = dict(router.metadata or {})
        group = str(metadata.get("network_group", "chiplet0"))
        role = str(metadata.get("network_role", "chiplet"))
        position = router.position or {}
        routers.append(
            {
                "id": router_id,
                "x": float(position.get("x", 0)),
                "y": float(position.get("y", 0)),
                "network_role": role,
            }
        )
        router_to_chiplet[router_id] = group
        chiplet = chiplets.setdefault(
            group,
            {
                "id": group,
                "role": role,
                "stack_id": str(metadata.get("stack_id", "")),
                "stack_level": metadata.get("stack_level"),
                "stack_size": metadata.get("stack_size"),
                "stack_order": str(metadata.get("stack_order", "")),
                "routers": [],
            },
        )
        chiplet["routers"].append(router_id)

    for link in network.links:
        if link.src not in network.routers or link.dst not in network.routers:
            continue
        links.append(
            {
                "src": link.src,
                "dst": link.dst,
                "link_type": link.link_type or "fabric",
                "src_side": link.src_outport,
                "dst_side": link.dst_inport,
            }
        )

    stacks = []
    by_stack: Dict[str, list[str]] = {}
    for chiplet in chiplets.values():
        stack_id = str(chiplet.get("stack_id") or "")
        if stack_id:
            by_stack.setdefault(stack_id, []).append(chiplet["id"])
    for stack_id, members in sorted(by_stack.items()):
        ordered = sorted(
            members,
            key=lambda chiplet_id: (
                chiplets[chiplet_id].get("stack_level") is None,
                chiplets[chiplet_id].get("stack_level") or 0,
                chiplet_id,
            ),
        )
        stacks.append({"id": stack_id, "networks": ordered})

    return {
        "routers": routers,
        "links": links,
        "chiplets": sorted(chiplets.values(), key=lambda item: item["id"]),
        "routerToChiplet": router_to_chiplet,
        "stacks": stacks,
        "metadata": dict(network.metadata or {}),
    }


def _system_from_visualization(
    name: str,
    visualization: Dict[str, Any],
    network: Optional[Any] = None,
) -> ChipletSystem:
    metadata = dict((network.metadata if network is not None else {}) or {})
    project = ChipletSystem(
        name=name,
        backend=getattr(network, "backend", "garnet"),
        integration_mode=getattr(network, "integration_mode", "standalone"),
        direction_policy=getattr(network, "direction_policy", "auto"),
        default_link_latency=getattr(network, "default_link_latency", 2),
        default_router_latency=getattr(network, "default_router_latency", 1),
        default_bandwidth=getattr(network, "default_bandwidth", 32),
        routing_algorithm=getattr(network, "routing_algorithm", "weight-based"),
        vcs_per_vnet=getattr(network, "vcs_per_vnet", 4),
        ni_flit_size=getattr(network, "ni_flit_size", 16),
        garnet_flit_trace_enable=getattr(network, "garnet_flit_trace_enable", False),
        garnet_flit_trace_filename=getattr(
            network, "garnet_flit_trace_filename", "garnet_flit_trace.log"
        ),
        metadata=metadata,
    )

    chiplets = visualization.get("chiplets", [])
    router_positions = {item["id"]: item for item in visualization.get("routers", [])}
    router_to_chiplet = visualization.get("routerToChiplet", {})

    for chiplet_data in chiplets:
        chiplet_name = chiplet_data["id"]
        routers = {
            router_id: RouterSpec(
                id=router_id,
                latency=int(
                    getattr(
                        (network.routers.get(router_id) if network is not None else None),
                        "latency",
                        project.default_router_latency,
                    )
                    or project.default_router_latency
                ),
                metadata=dict(
                    (
                        getattr(
                            (network.routers.get(router_id) if network is not None else None),
                            "metadata",
                            {},
                        )
                        or {}
                    )
                ),
            )
            for router_id in chiplet_data.get("routers", [])
        }
        project.chiplets[chiplet_name] = Chiplet(
            name=chiplet_name,
            topology_name=chiplet_name,
            role=chiplet_data.get("role", "chiplet"),
            routers=routers,
            internal_links=[],
            endpoints={},
            metadata={
                "stack_id": chiplet_data.get("stack_id", ""),
                "stack_level": chiplet_data.get("stack_level"),
                "stack_size": chiplet_data.get("stack_size"),
                "stack_order": chiplet_data.get("stack_order", ""),
            },
            endpoints_dirty=False,
        )

    for link in visualization.get("links", []):
        src = link["src"]
        dst = link["dst"]
        src_chiplet = router_to_chiplet.get(src)
        dst_chiplet = router_to_chiplet.get(dst)
        if not src_chiplet or not dst_chiplet:
            continue
        src_router = src
        dst_router = dst
        spec = LinkSpec(
            src=src_router if src_chiplet == dst_chiplet else f"{src_chiplet}.{src_router}",
            dst=dst_router if src_chiplet == dst_chiplet else f"{dst_chiplet}.{dst_router}",
            latency=int(getattr(network.links[0], "latency", project.default_link_latency))
            if network is not None and getattr(network, "links", None)
            else project.default_link_latency,
            bandwidth=int(getattr(network.links[0], "bandwidth", project.default_bandwidth))
            if network is not None and getattr(network, "links", None)
            else project.default_bandwidth,
            bidirectional=True,
            weight=1,
            link_type=link.get("link_type", "fabric"),
            src_outport=link.get("src_side", ""),
            dst_inport=link.get("dst_side", ""),
            metadata={},
        )
        if src_chiplet == dst_chiplet:
            project.chiplets[src_chiplet].internal_links.append(spec)
        else:
            project.inter_chiplet_links.append(spec)

    if network is not None:
        for endpoint in network.endpoints.values():
            attach_to = endpoint.attach_to
            if not attach_to:
                continue
            chiplet_name = router_to_chiplet.get(attach_to)
            if not chiplet_name or chiplet_name not in project.chiplets:
                continue
            project.chiplets[chiplet_name].endpoints[endpoint.id] = EndpointSpec(
                id=endpoint.id,
                endpoint_type=endpoint.endpoint_type,
                attach_to=attach_to,
                metadata=dict(endpoint.metadata or {}),
            )

    for stack in visualization.get("stacks", []):
        stack_id = stack.get("id")
        networks = list(stack.get("networks", []))
        if stack_id and networks:
            project.stacks[str(stack_id)] = networks

    return project


def _copy_file(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)


def _detect_inputs(source: Path) -> Dict[str, Path]:
    if source.is_dir():
        candidates = {
            "project_json": source / "project.json",
            "generated_python": source / "generated_network.py",
            "visualization_topology": source / "visualization_topology.json",
        }
        return {key: value for key, value in candidates.items() if value.exists()}

    if source.suffix == ".py":
        return {"generated_python": source}

    if source.suffix == ".json":
        payload = json.loads(source.read_text())
        if "chiplets" in payload and "inter_chiplet_links" in payload:
            return {"project_json": source}
        if "routers" in payload and "links" in payload:
            return {"visualization_topology": source}

    raise ValueError(f"Unsupported topology source: {source}")


def _derive_name(
    explicit_name: str,
    inputs: Dict[str, Path],
    project_payload: Optional[Dict[str, Any]],
    visualization_payload: Optional[Dict[str, Any]],
    network: Optional[Any],
) -> str:
    if explicit_name:
        return explicit_name
    if project_payload and project_payload.get("name"):
        return str(project_payload["name"])
    if visualization_payload:
        meta_project = visualization_payload.get("metadata", {}).get("project")
        if meta_project:
            return str(meta_project)
    if network is not None and getattr(network, "name", None):
        return str(network.name)
    for key in ("project_json", "generated_python", "visualization_topology"):
        if key in inputs:
            return inputs[key].stem.replace("generated_network", "imported_topology")
    return "imported_topology"


def convert_topology(
    source: Path,
    *,
    name: str = "",
    output_root: Path = OUTPUT_ROOT,
    force: bool = False,
) -> Path:
    source = source.resolve()
    inputs = _detect_inputs(source)
    base_dir = source if source.is_dir() else source.parent

    for key, filename in (
        ("project_json", "project.json"),
        ("generated_python", "generated_network.py"),
        ("visualization_topology", "visualization_topology.json"),
    ):
        if key not in inputs:
            candidate = base_dir / filename
            if candidate.exists():
                inputs[key] = candidate

    project_payload = (
        json.loads(inputs["project_json"].read_text()) if "project_json" in inputs else None
    )
    visualization_payload = (
        json.loads(inputs["visualization_topology"].read_text())
        if "visualization_topology" in inputs
        else None
    )
    network = _load_network_module(inputs["generated_python"]) if "generated_python" in inputs else None
    if visualization_payload is None and network is not None:
        visualization_payload = _visualization_from_network(network)

    project_name = _derive_name(name, inputs, project_payload, visualization_payload, network)
    target_dir = output_root / project_name
    if target_dir.exists():
        if not force:
            raise ValueError(f"Target project already exists: {target_dir}")
        shutil.rmtree(target_dir)
    target_dir.mkdir(parents=True, exist_ok=True)

    if project_payload is None:
        if visualization_payload is None:
            raise ValueError("Could not build project.json: no visualization topology available.")
        project = _system_from_visualization(project_name, visualization_payload, network)
        project.save(target_dir / "project.json")
    else:
        ChipletSystem.from_dict(project_payload)
        _copy_file(inputs["project_json"], target_dir / "project.json")

    if "generated_python" in inputs:
        _copy_file(inputs["generated_python"], target_dir / "generated_network.py")
    else:
        project = ChipletSystem.from_dict(json.loads((target_dir / "project.json").read_text()))
        project.write_gem5_python(target_dir / "generated_network.py")

    if visualization_payload is not None:
        (target_dir / "visualization_topology.json").write_text(
            json.dumps(visualization_payload, indent=2)
        )
    else:
        project = ChipletSystem.from_dict(json.loads((target_dir / "project.json").read_text()))
        project.write_visualization_topology_json(target_dir / "visualization_topology.json")

    return target_dir


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Convert a topology source into a valid Network API project folder."
    )
    parser.add_argument("source", help="Topology source: project dir, generated_network.py, project.json, or visualization_topology.json")
    parser.add_argument("--name", default="", help="Target project name.")
    parser.add_argument("--output-root", default=str(OUTPUT_ROOT), help="Destination output root.")
    parser.add_argument("--force", action="store_true", help="Replace the target project if it already exists.")
    args = parser.parse_args()

    output = convert_topology(
        Path(args.source),
        name=args.name,
        output_root=Path(args.output_root),
        force=args.force,
    )
    print(output)


if __name__ == "__main__":
    main()
