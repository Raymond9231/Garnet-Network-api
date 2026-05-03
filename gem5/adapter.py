from copy import deepcopy

from .lowering import lower_to_gem5_simple
from ..model import Network


def build_simple_topology(
    abstract_network: Network,
    controllers,
    options,
    network,
    IntLink,
    ExtLink,
    Router,
):
    lowered = lower_to_gem5_simple(abstract_network, controllers)

    router_map = {}
    routers = []
    for router_cfg in lowered["routers"]:
        router = Router(
            router_id=int(router_cfg["id"].lstrip("r")),
            latency=router_cfg["latency"],
        )
        router_map[router_cfg["id"]] = router
        routers.append(router)
    network.routers = routers

    ext_links = []
    for link_id, endpoint_cfg in enumerate(lowered["endpoints"]):
        controller = lowered["controller_map"][endpoint_cfg["id"]]
        ext_links.append(
            ExtLink(
                link_id=link_id,
                ext_node=controller,
                int_node=router_map[endpoint_cfg["attach_to"]],
                latency=options.link_latency,
            )
        )
    network.ext_links = ext_links

    next_link_id = len(ext_links)
    int_links = []
    for link in lowered["links"]:
        if link["link_type"] == "attachment":
            continue
        src_router = router_map[link["src"]]
        dst_router = router_map[link["dst"]]
        int_links.append(
            IntLink(
                link_id=next_link_id,
                src_node=src_router,
                dst_node=dst_router,
                latency=link["latency"],
                weight=link["weight"],
            )
        )
        next_link_id += 1
        if link["bidirectional"]:
            int_links.append(
                IntLink(
                    link_id=next_link_id,
                    src_node=dst_router,
                    dst_node=src_router,
                    latency=link["latency"],
                    weight=link["weight"],
                )
            )
            next_link_id += 1
    network.int_links = int_links


def build_garnet_topology(
    abstract_network: Network,
    controllers,
    options,
    network,
    IntLink,
    ExtLink,
    Router,
):
    abstract_network.ensure_link_directions()
    lowered = lower_to_gem5_simple(abstract_network, controllers)

    router_map = {}
    routers = []
    for router_cfg in lowered["routers"]:
        router = Router(
            router_id=int(router_cfg["id"].lstrip("r")),
            latency=router_cfg["latency"],
        )
        router_map[router_cfg["id"]] = router
        routers.append(router)
    network.routers = routers

    network.vcs_per_vnet = abstract_network.vcs_per_vnet
    network.ni_flit_size = abstract_network.ni_flit_size
    network.routing_algorithm = _routing_algorithm_value(
        abstract_network.routing_algorithm
    )

    ext_links = []
    for link_id, endpoint_cfg in enumerate(lowered["endpoints"]):
        controller = lowered["controller_map"][endpoint_cfg["id"]]
        ext_links.append(
            ExtLink(
                link_id=link_id,
                ext_node=controller,
                int_node=router_map[endpoint_cfg["attach_to"]],
                latency=abstract_network.default_link_latency,
                width=abstract_network.ni_flit_size,
            )
        )
    network.ext_links = ext_links

    next_link_id = len(ext_links)
    int_links = []
    for link in lowered["links"]:
        if link["link_type"] == "attachment":
            continue
        src_router = router_map[link["src"]]
        dst_router = router_map[link["dst"]]
        int_links.append(
            IntLink(
                link_id=next_link_id,
                src_node=src_router,
                dst_node=dst_router,
                latency=link["latency"],
                weight=link["weight"],
                width=abstract_network.ni_flit_size,
                src_outport=link.get("src_outport", ""),
                dst_inport=link.get("dst_inport", ""),
            )
        )
        next_link_id += 1
        if link["bidirectional"]:
            reverse_src_outport = link.get("dst_inport", "")
            reverse_dst_inport = link.get("src_outport", "")
            int_links.append(
                IntLink(
                    link_id=next_link_id,
                    src_node=dst_router,
                    dst_node=src_router,
                    latency=link["latency"],
                    weight=link["weight"],
                    width=abstract_network.ni_flit_size,
                    src_outport=reverse_src_outport,
                    dst_inport=reverse_dst_inport,
                )
            )
            next_link_id += 1
    network.int_links = int_links


def _routing_algorithm_value(routing_algorithm):
    if isinstance(routing_algorithm, int):
        return routing_algorithm
    mapping = {
        None: 0,
        "weight-based": 0,
        "table": 0,
        "xy": 1,
        "custom": 2,
    }
    key = routing_algorithm.lower() if isinstance(routing_algorithm, str) else routing_algorithm
    if key not in mapping:
        raise ValueError(
            f"Unsupported Garnet routing_algorithm '{routing_algorithm}'. "
            "Use one of: weight-based, xy, custom."
        )
    return mapping[key]


def clone_network(network: Network) -> Network:
    return deepcopy(network)
