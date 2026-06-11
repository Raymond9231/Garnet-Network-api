#!/usr/bin/env python3

from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from network_api_baseline import ChipletSystem, Network, mesh
from network_api_baseline.config import OUTPUT_ROOT


OUT = OUTPUT_ROOT / "four_chiplet_one_interposer_garnet_standalone"


def connect_bundle(project, left_name, left_routers, right_name, right_routers):
    for left_router, right_router in zip(left_routers, right_routers):
        project.connect_chiplets(
            left_name,
            left_router,
            right_name,
            right_router,
            latency=1,
            bandwidth=32,
        )


def build_project():
    project = ChipletSystem(
        name="four_chiplet_one_interposer_garnet_standalone",
        backend="garnet",
        integration_mode="standalone",
        default_link_latency=2,
        default_router_latency=1,
        default_bandwidth=32,
        routing_algorithm="weight-based",
    )

    for name in ("A", "B", "C", "D"):
        project.create_chiplet(
            name,
            mesh(2, 4, latency=2, bandwidth=32),
            role="chiplet",
        )

    project.create_chiplet(
        "I",
        mesh(4, 4, latency=2, bandwidth=64),
        role="interposer",
    )

    # Bottom-to-top ordering for stack-aware visualization.
    project.create_stack("left_stack", ["B", "A"])
    project.create_stack("right_stack", ["D", "C"])

    # Structure:
    #   A -- B -- I
    #   C -- D -- I
    connect_bundle(project, "A", ("R4", "R5", "R6", "R7"), "B", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "B", ("R4", "R5", "R6", "R7"), "I", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "C", ("R4", "R5", "R6", "R7"), "D", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "D", ("R4", "R5", "R6", "R7"), "I", ("R12", "R13", "R14", "R15"))

    return project


def build_runtime_network(project: ChipletSystem) -> Network:
    visual = project.to_visualization_topology()
    positions = {
        router["id"].lower(): {"x": float(router["x"]), "y": float(router["y"])}
        for router in visual["routers"]
    }
    stack_membership = project._stack_membership()
    router_map = project._flat_router_map()

    runtime = Network(
        name=project.name,
        backend="garnet",
        integration_mode="standalone",
        direction_policy=project.direction_policy,
        default_link_latency=project.default_link_latency,
        default_router_latency=project.default_router_latency,
        default_bandwidth=project.default_bandwidth,
        routing_algorithm=project.routing_algorithm,
        vcs_per_vnet=project.vcs_per_vnet,
        ni_flit_size=project.ni_flit_size,
        garnet_flit_trace_enable=project.garnet_flit_trace_enable,
        garnet_flit_trace_filename=project.garnet_flit_trace_filename,
        metadata=project.metadata.copy(),
    )

    chiplet_router_entries = []
    for chiplet_name, chiplet in project.chiplets.items():
        for router_id, router in chiplet.routers.items():
            _, flat_router_id, _ = router_map[(chiplet_name, router_id)]
            chiplet_router_entries.append((chiplet_name, router_id, flat_router_id, router))
            runtime.add(
                flat_router_id,
                kind="router",
                latency=router.latency,
                position=positions.get(flat_router_id, None),
                metadata={
                    **router.metadata.copy(),
                    "network_group": chiplet_name,
                    "network_role": chiplet.role,
                    **stack_membership.get(chiplet_name, {}),
                },
            )

    for chiplet_name, chiplet in project.chiplets.items():
        for link in chiplet.internal_links:
            runtime.connect(
                router_map[(chiplet_name, link.src)][1],
                router_map[(chiplet_name, link.dst)][1],
                latency=link.latency,
                bandwidth=link.bandwidth,
                bidirectional=link.bidirectional,
                weight=link.weight,
                link_type=link.link_type,
                src_outport=link.src_outport,
                dst_inport=link.dst_inport,
                metadata=link.metadata.copy(),
            )

    for link in project.inter_chiplet_links:
        left_chiplet, left_router = link.src.split(".", 1)
        right_chiplet, right_router = link.dst.split(".", 1)
        runtime.connect(
            router_map[(left_chiplet, left_router)][1],
            router_map[(right_chiplet, right_router)][1],
            latency=link.latency,
            bandwidth=link.bandwidth,
            bidirectional=link.bidirectional,
            weight=link.weight,
            link_type=link.link_type,
            src_outport=link.src_outport,
            dst_inport=link.dst_inport,
            metadata=link.metadata.copy(),
        )

    # Standalone Garnet synthetic traffic expects explicit injector and home
    # terminals. We attach them only to chiplet routers so the interposer stays
    # transit-only in the runtime topology.
    chiplet_router_entries.sort(
        key=lambda entry: (entry[0], int(entry[1][1:]) if entry[1][1:].isdigit() else entry[1])
    )
    chiplet_router_entries = [
        entry for entry in chiplet_router_entries if entry[0] != "I"
    ]

    for index, (_, _, flat_router_id, _) in enumerate(chiplet_router_entries):
        runtime.attach_endpoint(
            f"l1_{index}",
            flat_router_id,
            endpoint_type="l1",
        )
    for index, (_, _, flat_router_id, _) in enumerate(chiplet_router_entries):
        runtime.attach_endpoint(
            f"dir_{index}",
            flat_router_id,
            endpoint_type="dir",
        )

    runtime.ensure_link_directions()
    runtime.validate()
    return runtime


def write_runtime_network_python(runtime: Network, path: Path, variable_name: str = "network") -> Path:
    lines = [
        "from network_api_baseline import Network",
        "",
        f"{variable_name} = Network(",
        f"    name={runtime.name!r},",
        f"    backend={runtime.backend!r},",
        f"    integration_mode={runtime.integration_mode!r},",
        f"    direction_policy={runtime.direction_policy!r},",
        f"    default_link_latency={runtime.default_link_latency},",
        f"    default_router_latency={runtime.default_router_latency},",
        f"    default_bandwidth={runtime.default_bandwidth},",
        f"    routing_algorithm={runtime.routing_algorithm!r},",
        f"    vcs_per_vnet={runtime.vcs_per_vnet},",
        f"    ni_flit_size={runtime.ni_flit_size},",
        f"    garnet_flit_trace_enable={runtime.garnet_flit_trace_enable},",
        f"    garnet_flit_trace_filename={runtime.garnet_flit_trace_filename!r},",
        ")",
        "",
    ]
    for router_id, router in runtime.routers.items():
        lines.append(
            f"{variable_name}.add({router_id!r}, kind='router', "
            f"latency={router.latency}, position={router.position!r}, metadata={router.metadata!r})"
        )
    lines.append("")
    for endpoint in runtime.endpoints.values():
        lines.append(
            f"{variable_name}.attach_endpoint({endpoint.id!r}, {endpoint.attach_to!r}, "
            f"endpoint_type={endpoint.endpoint_type!r})"
        )
    lines.append("")
    for link in runtime.links:
        if link.link_type == "attachment":
            continue
        lines.append(
            f"{variable_name}.connect({link.src!r}, {link.dst!r}, "
            f"latency={link.latency}, bandwidth={link.bandwidth}, "
            f"bidirectional={link.bidirectional}, weight={link.weight}, "
            f"link_type={link.link_type!r}, "
            f"src_outport={link.src_outport!r}, dst_inport={link.dst_inport!r})"
        )
    lines.append("")
    lines.append(f"{variable_name}.validate()")
    path.write_text("\n".join(lines) + "\n")
    return path


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)

    project = build_project()
    runtime = build_runtime_network(project)

    project.save(OUT / "project.json")
    project.write_visualization_topology_json(OUT / "visualization_topology.json")
    write_runtime_network_python(runtime, OUT / "generated_network.py")

    print(f"Saved project to {OUT}")
    print(f"Runtime routers: {len(runtime.routers)}")
    print(f"Runtime endpoints: {len(runtime.endpoints)}")
    print(f"Stacks: {project.stacks}")
    print("Networks:", ", ".join(project.chiplets.keys()))


if __name__ == "__main__":
    main()
