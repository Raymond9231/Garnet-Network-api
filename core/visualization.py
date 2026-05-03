from typing import List

from network_api_baseline.model import Network as FlatNetwork

from .project import ChipletSystem
from .types import TopologyTemplate


def _graph_prelude(name: str) -> List[str]:
    return [
        f'graph "{name}" {{',
        "  graph [",
        '    bgcolor="transparent",',
        '    layout="neato",',
        '    overlap="false",',
        '    splines="true",',
        '    pad="0.3",',
        '    nodesep="0.7",',
        '    ranksep="1.0",',
        "  ];",
        '  node [fontname="Segoe UI", fontsize=16];',
        '  edge [fontname="Segoe UI", color="#35546d", penwidth=2];',
    ]


def _router_line(node_id: str, label: str) -> str:
    return (
        f'  "{node_id}" [shape=box, style="rounded,filled", '
        f'fillcolor="#cde1f5", color="#31516b", penwidth=2.2, '
        f'label="{label}"];'
    )


def _endpoint_line(node_id: str, label: str) -> str:
    return (
        f'  "{node_id}" [shape=box, style="rounded,filled", '
        f'fillcolor="#ecd0de", color="#70485f", penwidth=2.0, '
        f'label="{label}"];'
    )


def chiplet_dot(system: ChipletSystem, chiplet_name: str) -> str:
    chiplet = system.chiplets[chiplet_name]
    lines = _graph_prelude(f"chiplet_{chiplet_name}")
    lines.append(f'  label="{chiplet_name}";')
    lines.append('  labelloc="t";')

    for router_id in chiplet.routers:
        lines.append(_router_line(router_id, router_id))

    for endpoint in chiplet.endpoints.values():
        lines.append(_endpoint_line(endpoint.id, endpoint.id))
        lines.append(
            f'  "{endpoint.id}" -- "{endpoint.attach_to}" '
            '[color="#70485f", penwidth=2.0];'
        )

    for link in chiplet.internal_links:
        lines.append(f'  "{link.src}" -- "{link.dst}";')

    lines.append("}")
    return "\n".join(lines) + "\n"


def template_dot(topology: TopologyTemplate) -> str:
    lines = _graph_prelude(f"template_{topology.name}")
    lines.append(f'  label="{topology.name}";')
    lines.append('  labelloc="t";')

    for router_id in topology.routers:
        lines.append(_router_line(router_id, router_id))

    for link in topology.links:
        lines.append(f'  "{link.src}" -- "{link.dst}";')

    lines.append("}")
    return "\n".join(lines) + "\n"


def system_dot(system: ChipletSystem) -> str:
    lines: List[str] = _graph_prelude("system")
    lines[3] = '    layout="dot",'
    lines[6] = '    nodesep="0.9",'
    lines[7] = '    ranksep="1.15",'

    for chiplet_name, chiplet in system.chiplets.items():
        lines.append(f'  subgraph "cluster_{chiplet_name}" {{')
        lines.append(f'    label="{chiplet_name}";')
        lines.append('    color="#99aeb9";')
        lines.append('    penwidth=1.8;')
        for router_id in chiplet.routers:
            global_id = f"{chiplet_name}.{router_id}"
            lines.append("    " + _router_line(global_id, router_id).strip())
        for endpoint in chiplet.endpoints.values():
            endpoint_id = f"{chiplet_name}.{endpoint.id}"
            attach_id = f"{chiplet_name}.{endpoint.attach_to}"
            lines.append("    " + _endpoint_line(endpoint_id, endpoint.id).strip())
            lines.append(
                f'    "{endpoint_id}" -- "{attach_id}" '
                '[color="#70485f", penwidth=2.0];'
            )
        for link in chiplet.internal_links:
            lines.append(f'    "{chiplet_name}.{link.src}" -- "{chiplet_name}.{link.dst}";')
        lines.append("  }")

    for link in system.inter_chiplet_links:
        lines.append(
            f'  "{link.src}" -- "{link.dst}" [style=dashed, color="#7c5a2e", penwidth=2.5];'
        )

    lines.append("}")
    return "\n".join(lines) + "\n"


def flat_network_dot(network: FlatNetwork) -> str:
    lines = _graph_prelude(f"flat_{network.name}")
    lines.append(f'  label="{network.name}";')
    lines.append('  labelloc="t";')

    for router in network.routers.values():
        lines.append(_router_line(router.id, router.id.upper()))

    for endpoint in network.endpoints.values():
        lines.append(_endpoint_line(endpoint.id, endpoint.id))

    for link in network.links:
        if link.link_type == "attachment":
            lines.append(
                f'  "{link.src}" -- "{link.dst}" [color="#70485f", penwidth=2.0];'
            )
        elif link.link_type == "inter-chiplet":
            lines.append(
                f'  "{link.src}" -- "{link.dst}" [style=dashed, color="#7c5a2e", penwidth=2.4];'
            )
        else:
            lines.append(f'  "{link.src}" -- "{link.dst}";')

    lines.append("}")
    return "\n".join(lines) + "\n"
