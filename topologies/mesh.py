from network_api_baseline.core.common import default_metadata
from network_api_baseline.core.types import LinkSpec, TopologyTemplate


def mesh(
    length: int, width: int, *, latency: int = 2, bandwidth: int = 32
) -> TopologyTemplate:
    if length < 2 or width < 2:
        raise ValueError("mesh requires length >= 2 and width >= 2.")
    nodes = length * width

    routers = [f"R{index}" for index in range(nodes)]
    links = []

    def router_id(row: int, col: int) -> str:
        return f"R{row * width + col}"

    for row in range(length):
        for col in range(width):
            if col + 1 < width:
                links.append(
                    LinkSpec(
                        src=router_id(row, col),
                        dst=router_id(row, col + 1),
                        latency=latency,
                        bandwidth=bandwidth,
                        bidirectional=True,
                        weight=1,
                        link_type="mesh-horizontal",
                        src_outport="East",
                        dst_inport="West",
                        metadata=default_metadata(),
                    )
                )
            if row + 1 < length:
                links.append(
                    LinkSpec(
                        src=router_id(row, col),
                        dst=router_id(row + 1, col),
                        latency=latency,
                        bandwidth=bandwidth,
                        bidirectional=True,
                        weight=1,
                        link_type="mesh-vertical",
                        src_outport="South",
                        dst_inport="North",
                        metadata=default_metadata(),
                    )
                )

    return TopologyTemplate(
        name=f"mesh_{length}x{width}",
        routers=routers,
        links=links,
        metadata=default_metadata(
            {"topology": "mesh", "length": length, "width": width}
        ),
    )
