#!/usr/bin/env python3

from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from network_api_baseline import ChipletSystem, mesh
from network_api_baseline.config import OUTPUT_ROOT


OUT = OUTPUT_ROOT / "four_chiplet_chain_interposer"


def connect_bundle(project, left, left_routers, right, right_routers):
    for left_router, right_router in zip(left_routers, right_routers):
        project.connect_chiplets(
            left,
            left_router,
            right,
            right_router,
            latency=1,
            bandwidth=32,
        )


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True)

    project = ChipletSystem(
        name="four_chiplet_chain_interposer",
        backend="garnet",
        integration_mode="standalone",
        default_link_latency=2,
        default_router_latency=1,
        default_bandwidth=32,
        routing_algorithm="weight-based",
        vcs_per_vnet=4,
        ni_flit_size=16,
    )

    for name in ("A", "B", "C", "D"):
        project.create_chiplet(name, mesh(2, 4, latency=2, bandwidth=32), role="chiplet")
        project.attach_endpoint(
            name,
            "l1",
            [f"R{i}" for i in range(8)],
            endpoint_type="l1",
        )

    project.create_chiplet("I", mesh(4, 4, latency=2, bandwidth=64), role="interposer")
    project.create_stack("left_stack", ["B", "A"])
    project.create_stack("right_stack", ["D", "C"])

    # Garnet_standalone sends synthetic requests to directory-side controllers.
    # Keep those ejection points on chiplet routers so the interposer is transit
    # only, not a packet sink. The first two also satisfy API-level l2/dir roles.
    project.attach_endpoint("A", "l2", "R0", endpoint_type="l2")
    project.attach_endpoint("D", "dir", "R7", endpoint_type="dir")
    dir_targets = (
        [("A", f"R{i}") for i in range(8)]
        + [("B", f"R{i}") for i in range(8)]
        + [("C", f"R{i}") for i in range(8)]
        + [("D", f"R{i}") for i in range(8)]
    )
    for index, (chiplet, router) in enumerate(dir_targets[2:], start=2):
        project.attach_endpoint(
            chiplet,
            f"standalone_dir_{index}",
            router,
            endpoint_type="terminal",
            metadata={"hidden": True, "purpose": "garnet_standalone_dir_target"},
        )

    # Requested high-level structure:
    #   A -- B -- I
    #   C -- D -- I
    # Four links per boundary keep the bundles visually and topologically clear.
    connect_bundle(project, "A", ("R4", "R5", "R6", "R7"), "B", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "B", ("R4", "R5", "R6", "R7"), "I", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "C", ("R4", "R5", "R6", "R7"), "D", ("R0", "R1", "R2", "R3"))
    connect_bundle(project, "D", ("R4", "R5", "R6", "R7"), "I", ("R12", "R13", "R14", "R15"))

    project.validate()
    project.save(OUT / "project.json")
    project.write_gem5_python(OUT / "generated_network.py")
    project.write_visualization_topology_json(OUT / "visualization_topology.json")

    flat = project.to_flat_network()
    print(f"Saved project to {OUT}")
    print(f"Routers: {len(flat.routers)}")
    print(f"Endpoints: {len(flat.endpoints)}")
    for index, endpoint in enumerate(flat.endpoints.values()):
        print(f"  terminal {index:02d}: {endpoint.id} -> {endpoint.attach_to}")


if __name__ == "__main__":
    main()
