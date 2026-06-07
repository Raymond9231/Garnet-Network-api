import importlib.util
import os
import sys
from pathlib import Path

from configs.topologies.BaseTopology import SimpleTopology

from network_api_baseline.gem5.adapter import (
    build_garnet_topology,
    build_simple_topology,
    clone_network,
)


def _load_exported_network():
    export_path = os.environ.get("NETWORK_API_EXPORT_PATH")
    if not export_path:
        raise ValueError("Set NETWORK_API_EXPORT_PATH to the exported network file.")
    path = Path(export_path).resolve()
    spec = importlib.util.spec_from_file_location("network_api_exported", path)
    if spec is None or spec.loader is None:
        raise ValueError(f"Could not load exported network file: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["network_api_exported"] = module
    spec.loader.exec_module(module)
    if not hasattr(module, "network"):
        raise ValueError(f"Exported file does not define a 'network' variable: {path}")
    return module.network


class ExportedNetwork(SimpleTopology):
    description = "ExportedNetwork"

    def __init__(self, controllers):
        super().__init__(controllers)

    def makeTopology(self, options, network, IntLink, ExtLink, Router):
        configured_network = _load_exported_network()
        abstract_network = clone_network(configured_network)
        if abstract_network.default_link_latency == 1:
            abstract_network.default_link_latency = options.link_latency
        if abstract_network.default_router_latency == 1:
            abstract_network.default_router_latency = options.router_latency
        if abstract_network.default_bandwidth == 1 and hasattr(
            options, "link_width_bits"
        ):
            abstract_network.default_bandwidth = options.link_width_bits // 8
        if abstract_network.backend == "garnet":
            options.vcs_per_vnet = abstract_network.vcs_per_vnet
            options.link_width_bits = abstract_network.ni_flit_size * 8
            options.routing_algorithm = _routing_algorithm_value(
                abstract_network.routing_algorithm
            )
            network.vcs_per_vnet = abstract_network.vcs_per_vnet
            network.ni_flit_size = abstract_network.ni_flit_size
            network.routing_algorithm = options.routing_algorithm
            if hasattr(network, "flit_trace_enable"):
                network.flit_trace_enable = abstract_network.garnet_flit_trace_enable
            if hasattr(network, "flit_trace_filename"):
                network.flit_trace_filename = (
                    abstract_network.garnet_flit_trace_filename
                )
            build_garnet_topology(
                abstract_network=abstract_network,
                controllers=self.nodes,
                options=options,
                network=network,
                IntLink=IntLink,
                ExtLink=ExtLink,
                Router=Router,
            )
            return
        if abstract_network.backend != "simple":
            raise ValueError(
                "ExportedNetwork supports backend='simple' or backend='garnet'."
            )
        build_simple_topology(
            abstract_network=abstract_network,
            controllers=self.nodes,
            options=options,
            network=network,
            IntLink=IntLink,
            ExtLink=ExtLink,
            Router=Router,
        )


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
