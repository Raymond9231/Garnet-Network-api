import json
import math
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple, Union

from network_api_baseline.model import Network as FlatNetwork, _direction_pair

from .chiplet_spec import load_chiplet_spec
from .chiplet_object_bridge import translate_chiplet_object
from .common import default_metadata
from .types import (
    Chiplet,
    EndpointSpec,
    ImportedChipletConstraint,
    ImportedChipletSpec,
    LinkSpec,
    RouterSpec,
    TopologyTemplate,
)


class ChipletSystem:
    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ChipletSystem":
        project = cls(
            name=data["name"],
            backend=data.get("backend", "simple"),
            integration_mode=data.get("integration_mode", "ruby"),
            direction_policy=data.get("direction_policy", "auto"),
            default_link_latency=data.get("default_link_latency", 2),
            default_router_latency=data.get("default_router_latency", 1),
            default_bandwidth=data.get("default_bandwidth", 32),
            routing_algorithm=data.get("routing_algorithm", "weight-based"),
            vcs_per_vnet=data.get("vcs_per_vnet", 4),
            ni_flit_size=data.get("ni_flit_size", 16),
            garnet_flit_trace_enable=data.get("garnet_flit_trace_enable", False),
            garnet_flit_trace_filename=data.get(
                "garnet_flit_trace_filename", "garnet_flit_trace.log"
            ),
            testing=data.get("testing"),
            metadata=data.get("metadata"),
        )
        imported = data.get("imported_chiplet_spec")
        if imported:
            project.imported_chiplet_spec = ImportedChipletSpec(
                chiplets={
                    name: ImportedChipletConstraint(
                        name=name,
                        l1_count=value.get("l1_count", 0),
                        l2_count=value.get("l2_count", 0),
                        dir_count=value.get("dir_count", 0),
                        metadata=value.get("metadata", {}),
                    )
                    for name, value in imported.get("chiplets", {}).items()
                },
                allowed_interconnections=[
                    tuple(pair)
                    for pair in imported.get("allowed_interconnections", [])
                ],
                metadata=imported.get("metadata", {}),
            )
        for chiplet_name, chiplet_data in data.get("chiplets", {}).items():
            project.chiplets[chiplet_name] = Chiplet(
                name=chiplet_data["name"],
                topology_name=chiplet_data["topology_name"],
                role=chiplet_data.get("role", "chiplet"),
                routers={
                    router_id: RouterSpec(
                        id=router_value["id"],
                        latency=router_value["latency"],
                        metadata=router_value.get("metadata", {}),
                    )
                    for router_id, router_value in chiplet_data["routers"].items()
                },
                internal_links=[
                    LinkSpec(
                        src=link["src"],
                        dst=link["dst"],
                        latency=link["latency"],
                        bandwidth=link["bandwidth"],
                        bidirectional=link.get("bidirectional", True),
                        weight=link.get("weight", 1),
                        link_type=link.get("link_type", "fabric"),
                        src_outport=link.get("src_outport", ""),
                        dst_inport=link.get("dst_inport", ""),
                        metadata=link.get("metadata", {}),
                    )
                    for link in chiplet_data.get("internal_links", [])
                ],
                endpoints={
                    endpoint_id: EndpointSpec(
                        id=endpoint_value["id"],
                        endpoint_type=endpoint_value["endpoint_type"],
                        attach_to=endpoint_value["attach_to"],
                        metadata=endpoint_value.get("metadata", {}),
                    )
                    for endpoint_id, endpoint_value in chiplet_data.get(
                        "endpoints", {}
                    ).items()
                },
                metadata=chiplet_data.get("metadata", {}),
                endpoints_dirty=chiplet_data.get("endpoints_dirty", False),
                last_invalidation_reason=chiplet_data.get(
                    "last_invalidation_reason"
                ),
            )
        project.inter_chiplet_links = [
            LinkSpec(
                src=link["src"],
                dst=link["dst"],
                latency=link["latency"],
                bandwidth=link["bandwidth"],
                bidirectional=link.get("bidirectional", True),
                weight=link.get("weight", 1),
                link_type=link.get("link_type", "inter-chiplet"),
                src_outport=link.get("src_outport", ""),
                dst_inport=link.get("dst_inport", ""),
                metadata=link.get("metadata", {}),
            )
            for link in data.get("inter_chiplet_links", [])
        ]
        project.stacks = {
            stack_name: list(networks)
            for stack_name, networks in data.get("stacks", {}).items()
        }
        return project

    def __init__(
        self,
        name: str,
        backend: str = "simple",
        integration_mode: str = "ruby",
        direction_policy: str = "auto",
        default_link_latency: int = 2,
        default_router_latency: int = 1,
        default_bandwidth: int = 32,
        routing_algorithm: Optional[str] = "weight-based",
        vcs_per_vnet: int = 4,
        ni_flit_size: int = 16,
        garnet_flit_trace_enable: bool = False,
        garnet_flit_trace_filename: str = "garnet_flit_trace.log",
        testing: Optional[Dict[str, Any]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        self.name = name
        self.backend = backend
        self.integration_mode = integration_mode
        self.direction_policy = direction_policy
        self.default_link_latency = default_link_latency
        self.default_router_latency = default_router_latency
        self.default_bandwidth = default_bandwidth
        self.routing_algorithm = routing_algorithm
        self.vcs_per_vnet = vcs_per_vnet
        self.ni_flit_size = ni_flit_size
        self.garnet_flit_trace_enable = garnet_flit_trace_enable
        self.garnet_flit_trace_filename = garnet_flit_trace_filename
        self.testing = self._normalize_testing_config(testing)
        self.metadata = default_metadata(metadata)
        self.imported_chiplet_spec: Optional[ImportedChipletSpec] = None
        self.chiplets: Dict[str, Chiplet] = {}
        self.inter_chiplet_links: List[LinkSpec] = []
        self.stacks: Dict[str, List[str]] = {}

    def import_chiplet_spec(self, path: Union[str, Path]) -> ImportedChipletSpec:
        spec = load_chiplet_spec(Path(path))
        self.imported_chiplet_spec = spec
        return spec

    def import_chiplet_object(
        self, chiplet_object: Any, *, enabled: Optional[bool] = None
    ) -> ImportedChipletSpec:
        translated = translate_chiplet_object(chiplet_object, enabled=enabled)
        self.imported_chiplet_spec = translated.imported_spec
        return self.imported_chiplet_spec

    def create_chiplet(
        self,
        chiplet_name: str,
        topology: TopologyTemplate,
        router_latency: Optional[int] = None,
        link_latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        role: str = "chiplet",
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Chiplet:
        if chiplet_name in self.chiplets:
            raise ValueError(f"Chiplet '{chiplet_name}' already exists.")
        normalized_role = self._normalized_network_role(role)
        if normalized_role != "interposer":
            self._ensure_chiplet_name_allowed(chiplet_name)
        chiplet = self._instantiate_chiplet(
            chiplet_name=chiplet_name,
            topology=topology,
            router_latency=router_latency,
            link_latency=link_latency,
            bandwidth=bandwidth,
            role=normalized_role,
            metadata=metadata,
        )
        self.chiplets[chiplet_name] = chiplet
        return chiplet

    def delete_chiplet(self, chiplet_name: str) -> None:
        self._require_chiplet(chiplet_name)
        del self.chiplets[chiplet_name]
        for stack_name in list(self.stacks):
            self.stacks[stack_name] = [
                name for name in self.stacks[stack_name] if name != chiplet_name
            ]
            if not self.stacks[stack_name]:
                del self.stacks[stack_name]
        self.inter_chiplet_links = [
            link
            for link in self.inter_chiplet_links
            if not (
                link.src.startswith(f"{chiplet_name}.")
                or link.dst.startswith(f"{chiplet_name}.")
            )
        ]

    def create_stack(self, stack_name: str, networks: Sequence[str]) -> None:
        """Declare a vertical stack from bottom to top."""
        if not stack_name:
            raise ValueError("stack_name must be non-empty.")
        if not networks:
            raise ValueError("A stack must contain at least one network.")
        seen = set()
        ordered_networks = []
        for network_name in networks:
            self._require_chiplet(network_name)
            if network_name in seen:
                raise ValueError(f"Network '{network_name}' appears twice in stack.")
            seen.add(network_name)
            ordered_networks.append(network_name)
        for existing_stack, existing_networks in self.stacks.items():
            overlap = set(existing_networks) & seen
            if overlap and existing_stack != stack_name:
                raise ValueError(
                    "Networks can belong to only one stack. "
                    f"Already stacked: {', '.join(sorted(overlap))}."
                )
        self.stacks[stack_name] = ordered_networks

    def stack(self, stack_name: str, networks: Sequence[str]) -> None:
        self.create_stack(stack_name, networks)

    def clear_stack(self, stack_name: str) -> None:
        if stack_name in self.stacks:
            del self.stacks[stack_name]

    def replace_chiplet_topology(
        self,
        chiplet_name: str,
        topology: TopologyTemplate,
        router_latency: Optional[int] = None,
        link_latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Chiplet:
        self._require_chiplet(chiplet_name)
        old_role = self.chiplets[chiplet_name].role
        chiplet = self._instantiate_chiplet(
            chiplet_name=chiplet_name,
            topology=topology,
            router_latency=router_latency,
            link_latency=link_latency,
            bandwidth=bandwidth,
            role=old_role,
            metadata=metadata,
        )
        self.chiplets[chiplet_name] = chiplet
        self.inter_chiplet_links = [
            link
            for link in self.inter_chiplet_links
            if not (
                link.src.startswith(f"{chiplet_name}.")
                or link.dst.startswith(f"{chiplet_name}.")
            )
        ]
        chiplet.last_invalidation_reason = (
            "Chiplet topology was replaced; endpoint attachments were cleared."
        )
        return chiplet

    def add_structure_to_chiplet(
        self,
        chiplet_name: str,
        topology: TopologyTemplate,
        connections: Sequence[Tuple[str, str]],
        router_latency: Optional[int] = None,
        link_latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        bridge_latency: Optional[int] = None,
        bridge_bandwidth: Optional[int] = None,
        bridge_weight: int = 1,
    ) -> Dict[str, str]:
        chiplet = self._require_chiplet(chiplet_name)
        if not connections:
            raise ValueError("At least one bridge connection is required.")

        existing_router_ids = set(chiplet.routers.keys())
        mapping = self._allocate_router_ids(chiplet, topology.routers)
        next_router_latency = router_latency or self.default_router_latency
        next_link_latency = link_latency or self.default_link_latency
        next_bandwidth = bandwidth or self.default_bandwidth
        next_bridge_latency = bridge_latency or next_link_latency
        next_bridge_bandwidth = bridge_bandwidth or next_bandwidth

        for new_local_id in topology.routers:
            chiplet.routers[mapping[new_local_id]] = RouterSpec(
                id=mapping[new_local_id],
                latency=next_router_latency,
                metadata=default_metadata(),
            )

        for link in topology.links:
            chiplet.internal_links.append(
                LinkSpec(
                    src=mapping[link.src],
                    dst=mapping[link.dst],
                    latency=link.latency or next_link_latency,
                    bandwidth=link.bandwidth or next_bandwidth,
                    bidirectional=link.bidirectional,
                    weight=link.weight,
                    link_type=link.link_type,
                    src_outport=link.src_outport,
                    dst_inport=link.dst_inport,
                    metadata=default_metadata(link.metadata),
                )
            )

        for existing_router, new_router in connections:
            if existing_router not in existing_router_ids:
                raise ValueError(
                    f"Unknown router '{existing_router}' in chiplet '{chiplet_name}'."
                )
            if new_router not in mapping:
                raise ValueError(
                    f"Unknown router '{new_router}' in add-on topology '{topology.name}'."
                )
            chiplet.internal_links.append(
                LinkSpec(
                    src=existing_router,
                    dst=mapping[new_router],
                    latency=next_bridge_latency,
                    bandwidth=next_bridge_bandwidth,
                    bidirectional=True,
                    weight=bridge_weight,
                    link_type="addon-bridge",
                    metadata=default_metadata(),
                )
            )

        self._invalidate_chiplet_endpoints(
            chiplet,
            reason=(
                f"Chiplet '{chiplet_name}' router structure changed after adding "
                f"'{topology.name}'. Cache and memory endpoints were cleared."
            ),
        )
        return mapping

    def attach_endpoint(
        self,
        chiplet_name: str,
        endpoint_name: str,
        router_id: Union[str, Sequence[str]],
        endpoint_type: str,
        start_index: Optional[int] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ):
        chiplet = self._require_chiplet(chiplet_name)
        if isinstance(router_id, (list, tuple)):
            next_index = (
                start_index
                if start_index is not None
                else self._next_endpoint_index(endpoint_name)
            )
            for offset, one_router_id in enumerate(router_id):
                self.attach_endpoint(
                    chiplet_name,
                    f"{endpoint_name}_{next_index + offset}",
                    one_router_id,
                    endpoint_type=endpoint_type,
                    metadata=metadata,
                )
            return

        if self._is_endpoint_role_name(endpoint_name):
            endpoint_name = (
                f"{endpoint_name}_{start_index}"
                if start_index is not None
                else self._allocate_endpoint_id(endpoint_name)
            )

        if router_id not in chiplet.routers:
            raise ValueError(
                f"Unknown router '{router_id}' in chiplet '{chiplet_name}'."
            )
        if endpoint_name in chiplet.endpoints:
            raise ValueError(
                f"Endpoint '{endpoint_name}' already exists in chiplet '{chiplet_name}'."
            )
        self._ensure_endpoint_quota(
            chiplet_name,
            endpoint_name,
            endpoint_type,
            router_id if isinstance(router_id, str) else None,
        )
        endpoint_metadata = default_metadata(metadata)
        if self.backend == "garnet" and self.integration_mode == "standalone":
            endpoint_metadata.update(
                {
                    "terminal_kind": "source_sink",
                    "terminal_profile": self._standalone_terminal_profile(
                        endpoint_type
                    ),
                }
            )
        chiplet.endpoints[endpoint_name] = EndpointSpec(
            id=endpoint_name,
            endpoint_type=endpoint_type,
            attach_to=router_id,
            metadata=endpoint_metadata,
        )
        chiplet.endpoints_dirty = False

    def reset_chiplet_endpoints(self, chiplet_name: str) -> None:
        chiplet = self._require_chiplet(chiplet_name)
        chiplet.endpoints.clear()
        chiplet.endpoints_dirty = False
        chiplet.last_invalidation_reason = (
            f"Endpoints were reset manually for network '{chiplet_name}'."
        )

    def connect_chiplets(
        self,
        left_chiplet: str,
        left_router: str,
        right_chiplet: str,
        right_router: str,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        bidirectional: bool = True,
        weight: int = 1,
        link_type: str = "inter-chiplet",
        direction: Optional[Union[str, Sequence[str]]] = None,
        src_outport: Optional[str] = None,
        dst_inport: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> LinkSpec:
        self._require_router(left_chiplet, left_router)
        self._require_router(right_chiplet, right_router)
        if left_chiplet == right_chiplet:
            raise ValueError("Use add_structure_to_chiplet for single-chiplet add-ons.")
        self._ensure_interconnect_allowed(left_chiplet, right_chiplet)
        next_src_outport, next_dst_inport = _direction_pair(
            direction, src_outport, dst_inport
        )
        link = LinkSpec(
            src=f"{left_chiplet}.{left_router}",
            dst=f"{right_chiplet}.{right_router}",
            latency=latency or self.default_link_latency,
            bandwidth=bandwidth or self.default_bandwidth,
            bidirectional=bidirectional,
            weight=weight,
            link_type=link_type,
            src_outport=next_src_outport,
            dst_inport=next_dst_inport,
            metadata=default_metadata(metadata),
        )
        self.inter_chiplet_links.append(link)
        return link

    def connect_within_chiplet(
        self,
        chiplet_name: str,
        left_router: str,
        right_router: str,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        bidirectional: bool = True,
        weight: int = 1,
        link_type: str = "intra-chiplet",
        direction: Optional[Union[str, Sequence[str]]] = None,
        src_outport: Optional[str] = None,
        dst_inport: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> LinkSpec:
        chiplet = self._require_chiplet(chiplet_name)
        if left_router == right_router:
            raise ValueError("Choose two different routers.")
        self._require_router(chiplet_name, left_router)
        self._require_router(chiplet_name, right_router)
        next_src_outport, next_dst_inport = _direction_pair(
            direction, src_outport, dst_inport
        )
        link = LinkSpec(
            src=left_router,
            dst=right_router,
            latency=latency or self.default_link_latency,
            bandwidth=bandwidth or self.default_bandwidth,
            bidirectional=bidirectional,
            weight=weight,
            link_type=link_type,
            src_outport=next_src_outport,
            dst_inport=next_dst_inport,
            metadata=default_metadata(metadata),
        )
        chiplet.internal_links.append(link)
        self._invalidate_chiplet_endpoints(
            chiplet,
            reason=(
                f"Network '{chiplet_name}' router links changed. Cache and memory "
                "endpoints were cleared."
            ),
        )
        return link

    def update_link(
        self,
        link_id: str,
        *,
        latency: Optional[int] = None,
        bandwidth: Optional[int] = None,
        weight: Optional[int] = None,
    ) -> LinkSpec:
        link = self._resolve_link_id(link_id)
        if latency is not None:
            if latency < 1:
                raise ValueError("Link latency must be >= 1.")
            link.latency = latency
        if bandwidth is not None:
            if bandwidth < 1:
                raise ValueError("Link bandwidth must be >= 1.")
            link.bandwidth = bandwidth
        if weight is not None:
            if weight < 1:
                raise ValueError("Link weight must be >= 1.")
            link.weight = weight
        return link

    def configure_testing(
        self,
        *,
        mode: str = "uniform_random",
        injection_rate: float = 0.1,
        max_packets_per_src: int = -1,
        max_ticks: int = 1000,
        src: str = "",
        dest: str = "",
        num_flits: int = 1,
        send_interval: int = 1,
    ) -> Dict[str, Any]:
        if not self.is_garnet_standalone():
            raise ValueError(
                "Testing configuration is only available for Garnet_standalone projects."
            )
        self.testing = self._normalize_testing_config(
            {
                "mode": mode,
                "uniform_random": {
                    "injection_rate": injection_rate,
                    "max_packets_per_src": max_packets_per_src,
                    "max_ticks": max_ticks,
                },
                "specified_src_dest": {
                    "src": src,
                    "dest": dest,
                    "num_flits": num_flits,
                    "send_interval": send_interval,
                },
            }
        )
        self._validate_testing_topology(self.testing)
        return dict(self.testing)

    def extension_preview(
        self, chiplet_name: str, topology: TopologyTemplate
    ) -> Dict[str, Dict[str, Any]]:
        chiplet = self._require_chiplet(chiplet_name)
        return {
            "existing": {
                "name": chiplet_name,
                "routers": list(chiplet.routers.keys()),
                "links": [link.to_dict() for link in chiplet.internal_links],
                "endpoints": [
                    endpoint.to_dict() for endpoint in chiplet.endpoints.values()
                ],
            },
            "addition": topology.to_dict(),
        }

    def chiplet_warnings(self, chiplet_name: str) -> List[str]:
        chiplet = self._require_chiplet(chiplet_name)
        warnings = []
        if chiplet.role == "interposer":
            return warnings
        if chiplet.endpoints_dirty:
            warnings.append(
                "Endpoint attachments need to be recreated after the last "
                "structural modification."
            )
        if self._count_role(chiplet.endpoints.values(), "l2") > 1:
            warnings.append("At most one L2 endpoint is allowed in a network.")
        if self._count_role(chiplet.endpoints.values(), "memory") > 1:
            warnings.append(
                "At most one memory-side endpoint is allowed in a network."
            )
        return warnings

    def system_warnings(self) -> List[str]:
        warnings = []
        if self.imported_chiplet_spec is not None:
            declared = set(self.imported_chiplet_spec.chiplets)
            built = {
                name
                for name, chiplet in self.chiplets.items()
                if chiplet.role != "interposer"
            }
            missing = sorted(declared - built)
            extra = sorted(built - declared)
            if missing:
                warnings.append(
                    "Missing networks required by imported chiplet spec: "
                    + ", ".join(missing)
                )
            if extra:
                warnings.append(
                    "Unexpected networks not present in imported chiplet spec: "
                    + ", ".join(extra)
                )
        if self.disconnected_chiplets():
            return warnings
        endpoints = [
            endpoint
            for chiplet in self.chiplets.values()
            for endpoint in chiplet.endpoints.values()
        ]
        if self.imported_chiplet_spec is not None:
            for chiplet_name, constraint in self.imported_chiplet_spec.chiplets.items():
                if chiplet_name not in self.chiplets:
                    continue
                chiplet = self.chiplets[chiplet_name]
                counts = {
                    "l1": self._count_role(chiplet.endpoints.values(), "l1"),
                    "l2": self._count_role(chiplet.endpoints.values(), "l2"),
                    "dir": self._count_role(chiplet.endpoints.values(), "memory"),
                }
                if counts["l1"] != constraint.l1_count:
                    warnings.append(
                        f"Network '{chiplet_name}' must have exactly {constraint.l1_count} L1 endpoints from imported chiplet spec."
                    )
                if counts["l2"] != constraint.l2_count:
                    warnings.append(
                        f"Network '{chiplet_name}' must have exactly {constraint.l2_count} L2 endpoints from imported chiplet spec."
                    )
                if counts["dir"] != constraint.dir_count:
                    warnings.append(
                        f"Network '{chiplet_name}' must have exactly {constraint.dir_count} directory endpoints from imported chiplet spec."
                    )
            allowed = {
                tuple(sorted(pair))
                for pair in self.imported_chiplet_spec.allowed_interconnections
            }
            if allowed:
                existing_pairs = {
                    tuple(sorted((link.src.split(".", 1)[0], link.dst.split(".", 1)[0])))
                    for link in self.inter_chiplet_links
                }
                missing_pairs = sorted(allowed - existing_pairs)
                if missing_pairs:
                    warnings.append(
                        "Missing required interconnections from imported chiplet spec: "
                        + ", ".join(f"{left}<->{right}" for left, right in missing_pairs)
                    )
        if not any(endpoint.id.lower().startswith("l1") for endpoint in endpoints):
            warnings.append("The whole structure needs at least one L1 endpoint.")
        if not any(endpoint.id.lower().startswith("l2") for endpoint in endpoints):
            warnings.append("The whole structure needs at least one L2 endpoint.")
        if not any(
            endpoint.id.lower().startswith(("dir", "mem"))
            or endpoint.endpoint_type in ("memory", "dir", "mem")
            for endpoint in endpoints
        ):
            warnings.append(
                "The whole structure needs at least one memory-side endpoint."
            )
        return warnings

    def validate(self) -> None:
        if self.backend not in ("simple", "garnet"):
            raise ValueError("backend must be either 'simple' or 'garnet'.")
        if self.integration_mode not in ("ruby", "standalone"):
            raise ValueError("integration_mode must be either 'ruby' or 'standalone'.")
        if self.backend == "simple" and self.integration_mode != "ruby":
            raise ValueError("simple backend only supports integration_mode='ruby'.")
        if self.testing and not self.is_garnet_standalone():
            raise ValueError(
                "Testing configuration is only available for Garnet_standalone projects."
            )
        if self.testing:
            self._validate_testing_topology(self.testing)
        if not self.chiplets:
            raise ValueError("At least one chiplet must be defined.")
        stacked_networks = set()
        for stack_name, networks in self.stacks.items():
            if not networks:
                raise ValueError(f"Stack '{stack_name}' is empty.")
            for network_name in networks:
                if network_name not in self.chiplets:
                    raise ValueError(
                        f"Stack '{stack_name}' references unknown network "
                        f"'{network_name}'."
                    )
                if network_name in stacked_networks:
                    raise ValueError(
                        f"Network '{network_name}' appears in more than one stack."
                    )
                stacked_networks.add(network_name)

        for chiplet_name, chiplet in self.chiplets.items():
            self._validate_chiplet(chiplet_name, chiplet)
        dirty_chiplets = [
            chiplet_name
            for chiplet_name in self.chiplets
            if self.chiplets[chiplet_name].endpoints_dirty
        ]
        if dirty_chiplets:
            raise ValueError(
                "These networks still need endpoint reattachment after a "
                f"structural edit: {', '.join(sorted(dirty_chiplets))}."
            )

        unreached = self.disconnected_chiplets()
        if unreached:
            raise ValueError(
                "Global network is not fully connected. Unreachable networks: "
                + ", ".join(sorted(unreached))
            )

        system_warnings = self.system_warnings()
        if system_warnings:
            raise ValueError(" ".join(system_warnings))

    def disconnected_chiplets(self) -> List[str]:
        if not self.chiplets:
            return []
        adjacency = {chiplet_name: set() for chiplet_name in self.chiplets}
        for link in self.inter_chiplet_links:
            left_chiplet, _ = link.src.split(".", 1)
            right_chiplet, _ = link.dst.split(".", 1)
            adjacency[left_chiplet].add(right_chiplet)
            adjacency[right_chiplet].add(left_chiplet)
        if len(self.chiplets) == 1:
            return []
        seed = next(iter(self.chiplets))
        stack = [seed]
        seen = set()
        while stack:
            node = stack.pop()
            if node in seen:
                continue
            seen.add(node)
            stack.extend(adjacency[node] - seen)
        return sorted(set(self.chiplets) - seen)

    def to_dict(self) -> Dict[str, Any]:
        chiplets_payload = {}
        for chiplet_name, chiplet in self.chiplets.items():
            chiplet_payload = chiplet.to_dict()
            chiplet_payload["internal_links"] = [
                self._serialize_internal_link(chiplet_name, index, link)
                for index, link in enumerate(chiplet.internal_links)
            ]
            chiplets_payload[chiplet_name] = chiplet_payload
        return {
            "name": self.name,
            "backend": self.backend,
            "integration_mode": self.integration_mode,
            "direction_policy": self.direction_policy,
            "default_link_latency": self.default_link_latency,
            "default_router_latency": self.default_router_latency,
            "default_bandwidth": self.default_bandwidth,
            "routing_algorithm": self.routing_algorithm,
            "vcs_per_vnet": self.vcs_per_vnet,
            "ni_flit_size": self.ni_flit_size,
            "garnet_flit_trace_enable": self.garnet_flit_trace_enable,
            "garnet_flit_trace_filename": self.garnet_flit_trace_filename,
            "testing": dict(self.testing) if self.testing else None,
            "metadata": self.metadata,
            "imported_chiplet_spec": (
                self.imported_chiplet_spec.to_dict()
                if self.imported_chiplet_spec is not None
                else None
            ),
            "chiplets": chiplets_payload,
            "inter_chiplet_links": [
                self._serialize_inter_link(index, link)
                for index, link in enumerate(self.inter_chiplet_links)
            ],
            "stacks": {name: list(networks) for name, networks in self.stacks.items()},
        }

    def save(self, path: Union[str, Path]) -> Path:
        path = Path(path)
        path.write_text(json.dumps(self.to_dict(), indent=2))
        return path

    def write_visualization_topology_json(self, path: Union[str, Path]) -> Path:
        path = Path(path)
        path.write_text(json.dumps(self.to_visualization_topology(), indent=2))
        return path

    def to_flat_network(self) -> FlatNetwork:
        flat = FlatNetwork(
            name=self.name,
            backend=self.backend,
            integration_mode=self.integration_mode,
            direction_policy=self.direction_policy,
            default_link_latency=self.default_link_latency,
            default_router_latency=self.default_router_latency,
            default_bandwidth=self.default_bandwidth,
            routing_algorithm=self.routing_algorithm,
            vcs_per_vnet=self.vcs_per_vnet,
            ni_flit_size=self.ni_flit_size,
            garnet_flit_trace_enable=self.garnet_flit_trace_enable,
            garnet_flit_trace_filename=self.garnet_flit_trace_filename,
            metadata={
                **self.metadata.copy(),
                **({"testing": dict(self.testing)} if self.testing else {}),
            },
        )
        router_map = self._flat_router_map()
        chiplet_names = list(self.chiplets.keys())
        chiplet_gap_x = 860
        base_x = 120
        base_y = 100
        stack_membership = self._stack_membership()

        for chiplet_index, chiplet_name in enumerate(chiplet_names):
            chiplet = self.chiplets[chiplet_name]
            local_positions = self._chiplet_visual_positions(chiplet)
            offset_x = base_x + chiplet_index * chiplet_gap_x
            offset_y = base_y
            for router_id in chiplet.routers:
                _, flat_router_id, router = router_map[(chiplet_name, router_id)]
                local_position = local_positions.get(router_id, {"x": 0, "y": 0})
                position = {
                    "x": float(offset_x + local_position["x"]),
                    "y": float(offset_y + local_position["y"]),
                }
                flat.add(
                    flat_router_id,
                    kind="router",
                    latency=router.latency,
                    position=position,
                    metadata={
                        **router.metadata.copy(),
                        "network_group": chiplet_name,
                        "network_role": chiplet.role,
                        **stack_membership.get(chiplet_name, {}),
                    },
                )

        if self.is_garnet_standalone():
            if self.testing:
                self._populate_flat_garnet_endpoints_for_testing(flat, router_map)
            else:
                self._populate_flat_garnet_standalone_endpoints(flat, router_map)
        else:
            for chiplet_name, chiplet in self.chiplets.items():
                for endpoint in chiplet.endpoints.values():
                    flat.attach_endpoint(
                        endpoint.id,
                        router_map[(chiplet_name, endpoint.attach_to)][1],
                        endpoint_type=endpoint.endpoint_type,
                        metadata=endpoint.metadata.copy(),
                    )

        for chiplet_name, chiplet in self.chiplets.items():
            for link in self._deduplicated_bidirectional_links(chiplet.internal_links):
                flat.connect(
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

        for link in self._deduplicated_bidirectional_links(self.inter_chiplet_links):
            left_chiplet, left_router = link.src.split(".", 1)
            right_chiplet, right_router = link.dst.split(".", 1)
            flat.connect(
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
        if flat.backend == "garnet":
            flat.ensure_link_directions()
        return flat

    def _deduplicated_bidirectional_links(
        self, links: Sequence[LinkSpec]
    ) -> List[LinkSpec]:
        deduplicated: List[LinkSpec] = []
        seen_keys = set()
        for link in links:
            if not link.bidirectional:
                deduplicated.append(link)
                continue
            key = (
                tuple(sorted((link.src, link.dst))),
                link.latency,
                link.bandwidth,
                link.weight,
                link.link_type,
                json.dumps(link.metadata, sort_keys=True),
            )
            if key in seen_keys:
                continue
            seen_keys.add(key)
            deduplicated.append(link)
        return deduplicated

    def write_gem5_python(
        self, path: Union[str, Path], variable_name: str = "network"
    ) -> Path:
        path = Path(path)
        flat = self.to_flat_network()
        lines = [
            "import sys",
            "from pathlib import Path",
            "",
            "",
            "def _is_network_api_project_root(path: Path) -> bool:",
            "    required = (",
            "        '__init__.py',",
            "        'config.py',",
            "        'helper.py',",
            "        'core',",
            "        'web',",
            "        'gem5',",
            "        'topologies',",
            "    )",
            "    return all((path / entry).exists() for entry in required)",
            "",
            "",
            "def _bootstrap_network_api_import() -> None:",
            "    current = Path(__file__).resolve().parent",
            "    for candidate in (current, *current.parents):",
            "        if not _is_network_api_project_root(candidate):",
            "            continue",
            "        import_root = str(candidate.parent)",
            "        if import_root not in sys.path:",
            "            sys.path.insert(0, import_root)",
            "        return",
            "",
            "",
            "_bootstrap_network_api_import()",
            "",
            "from network_api_baseline import Network",
            "",
            f"{variable_name} = Network(",
            f"    name={flat.name!r},",
            f"    backend={flat.backend!r},",
            f"    integration_mode={flat.integration_mode!r},",
            f"    direction_policy={flat.direction_policy!r},",
            f"    default_link_latency={flat.default_link_latency},",
            f"    default_router_latency={flat.default_router_latency},",
            f"    default_bandwidth={flat.default_bandwidth},",
            f"    routing_algorithm={flat.routing_algorithm!r},",
            f"    vcs_per_vnet={flat.vcs_per_vnet},",
            f"    ni_flit_size={flat.ni_flit_size},",
            f"    garnet_flit_trace_enable={flat.garnet_flit_trace_enable},",
            f"    garnet_flit_trace_filename={flat.garnet_flit_trace_filename!r},",
            ")",
            "",
        ]
        for router_id, router in flat.routers.items():
            lines.append(
                f"{variable_name}.add({router_id!r}, kind='router', "
                f"latency={router.latency}, position={router.position!r}, metadata={router.metadata!r})"
            )
        lines.append("")
        for endpoint in flat.endpoints.values():
            lines.append(
                f"{variable_name}.attach_endpoint({endpoint.id!r}, {endpoint.attach_to!r}, "
                f"endpoint_type={endpoint.endpoint_type!r})"
            )
        lines.append("")
        for link in flat.links:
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

    def to_visualization_topology(self) -> Dict[str, Any]:
        chiplet_names = list(self.chiplets.keys())
        router_map = self._flat_router_map()
        routers: List[Dict[str, Any]] = []
        links: List[Dict[str, Any]] = []
        chiplets_payload: List[Dict[str, Any]] = []
        router_to_chiplet: Dict[str, str] = {}
        stack_membership = self._stack_membership()

        chiplet_offsets = self._visual_chiplet_offsets(chiplet_names)

        for chiplet_name in chiplet_names:
            chiplet = self.chiplets[chiplet_name]
            local_positions = self._chiplet_visual_positions(chiplet)
            offset_x, offset_y = chiplet_offsets[chiplet_name]

            local_router_ids = sorted(
                chiplet.routers.keys(), key=self._router_sort_key
            )
            stack_info = stack_membership.get(chiplet_name, {})
            chiplets_payload.append(
                {
                    "id": chiplet_name,
                    "role": chiplet.role,
                    "stack_id": stack_info.get("stack_id", ""),
                    "stack_level": stack_info.get("stack_level"),
                    "stack_size": stack_info.get("stack_size"),
                    "stack_order": stack_info.get("stack_order", ""),
                    "routers": [
                        self._visual_router_id(
                            router_map[(chiplet_name, router_id)][1]
                        )
                        for router_id in local_router_ids
                    ],
                }
            )

            for router_id in local_router_ids:
                pos = local_positions[router_id]
                global_router_id = self._visual_router_id(
                    router_map[(chiplet_name, router_id)][1]
                )
                routers.append(
                    {
                        "id": global_router_id,
                        "x": offset_x + pos["x"],
                        "y": offset_y + pos["y"],
                        "network_role": chiplet.role,
                    }
                )
                router_to_chiplet[global_router_id] = chiplet_name

            for link in chiplet.internal_links:
                links.append(
                    {
                        "src": self._visual_router_id(
                            router_map[(chiplet_name, link.src)][1]
                        ),
                        "dst": self._visual_router_id(
                            router_map[(chiplet_name, link.dst)][1]
                        ),
                        "link_type": link.link_type,
                        "src_side": link.src_outport,
                        "dst_side": link.dst_inport,
                    }
                )

        interconnect_links = []
        for link in self.inter_chiplet_links:
            left_chiplet, left_router = link.src.split(".", 1)
            right_chiplet, right_router = link.dst.split(".", 1)
            left_visual = self._visual_router_id(
                router_map[(left_chiplet, left_router)][1]
            )
            right_visual = self._visual_router_id(
                router_map[(right_chiplet, right_router)][1]
            )
            links.append(
                {
                    "src": left_visual,
                    "dst": right_visual,
                    "link_type": link.link_type,
                    "src_side": link.src_outport,
                    "dst_side": link.dst_inport,
                }
            )
            interconnect_links.append([left_visual, right_visual])

        self._assign_balanced_visual_ports(routers, links)

        return {
            "routers": routers,
            "links": links,
            "chiplets": chiplets_payload,
            "routerToChiplet": router_to_chiplet,
            "interconnectLinks": interconnect_links,
            "stacks": [
                {"id": stack_name, "networks": list(networks)}
                for stack_name, networks in self.stacks.items()
            ],
            "metadata": {
                "project": self.name,
                "backend": self.backend,
                "integration_mode": self.integration_mode,
                **({"testing": dict(self.testing)} if self.testing else {}),
            },
        }

    def _visual_chiplet_offsets(
        self, chiplet_names: Sequence[str]
    ) -> Dict[str, Tuple[int, int]]:
        """Place each declared stack in its own visual column.

        Stack order is bottom-to-top. Unstacked networks are rendered as
        one-layer columns so they do not collapse into another stack.
        """
        chiplet_set = set(chiplet_names)
        columns: List[Tuple[str, List[str], bool]] = []
        used = set()
        for stack_name, networks in self.stacks.items():
            valid_networks = [
                network_name for network_name in networks if network_name in chiplet_set
            ]
            if not valid_networks:
                continue
            columns.append((stack_name, valid_networks, True))
            used.update(valid_networks)
        for chiplet_name in chiplet_names:
            if chiplet_name not in used:
                columns.append((chiplet_name, [chiplet_name], False))

        if not columns:
            return {}

        base_x = 120
        base_y = 100
        column_gap_x = 900
        layer_gap_y = 430
        max_layers = max(len(networks) for _, networks, _ in columns)
        offsets: Dict[str, Tuple[int, int]] = {}
        for column_index, (_, networks, _) in enumerate(columns):
            column_x = base_x + column_index * column_gap_x
            for level, network_name in enumerate(networks):
                # Level 0 is bottom. Smaller y is visually higher.
                y_layer = max_layers - 1 - level
                offsets[network_name] = (column_x, base_y + y_layer * layer_gap_y)
        return offsets

    def _stack_membership(self) -> Dict[str, Dict[str, Any]]:
        membership = {}
        for stack_name, networks in self.stacks.items():
            stack_size = len(networks)
            for level, network_name in enumerate(networks):
                membership[network_name] = {
                    "stack_id": stack_name,
                    "stack_level": level,
                    "stack_size": stack_size,
                    "stack_order": "bottom-to-top",
                }
        return membership

    def _assign_balanced_visual_ports(
        self, routers: Sequence[Dict[str, Any]], links: Sequence[Dict[str, Any]]
    ) -> None:
        """Assign hidden visualization ports without exposing another user knob."""
        positions = {router["id"]: router for router in routers}
        incidents: Dict[str, List[Tuple[int, str, str]]] = {}
        for index, link in enumerate(links):
            incidents.setdefault(link["src"], []).append((index, "src", link["dst"]))
            incidents.setdefault(link["dst"], []).append((index, "dst", link["src"]))

        sides = ["North", "East", "South", "West"]
        for router_id, entries in incidents.items():
            counts = {side: 0 for side in sides}
            entries = sorted(
                entries,
                key=lambda entry: (
                    sides.index(
                        self._preferred_visual_side(
                            positions[router_id], positions[entry[2]]
                        )
                    ),
                    self._router_sort_key(entry[2]),
                ),
            )
            for link_index, endpoint, neighbor_id in entries:
                preferred = self._preferred_visual_side(
                    positions[router_id], positions[neighbor_id]
                )
                side = self._least_used_side(counts, sides, preferred)
                counts[side] += 1
                links[link_index][f"{endpoint}_side"] = side
                links[link_index][f"{endpoint}_port"] = f"{side}{counts[side]}"

    def _preferred_visual_side(
        self, router: Dict[str, Any], neighbor: Dict[str, Any]
    ) -> str:
        dx = neighbor["x"] - router["x"]
        dy = neighbor["y"] - router["y"]
        if abs(dx) >= abs(dy):
            return "East" if dx >= 0 else "West"
        return "South" if dy >= 0 else "North"

    def _least_used_side(
        self, counts: Dict[str, int], sides: Sequence[str], preferred: str
    ) -> str:
        min_count = min(counts.values())
        if counts[preferred] == min_count:
            return preferred
        start = sides.index(preferred)
        for offset in range(1, len(sides) + 1):
            side = sides[(start + offset) % len(sides)]
            if counts[side] == min_count:
                return side
        return preferred

    def _instantiate_chiplet(
        self,
        chiplet_name: str,
        topology: TopologyTemplate,
        router_latency: Optional[int],
        link_latency: Optional[int],
        bandwidth: Optional[int],
        role: str,
        metadata: Optional[Dict[str, Any]],
    ) -> Chiplet:
        routers = {
            router_id: RouterSpec(
                id=router_id,
                latency=router_latency or self.default_router_latency,
                metadata=default_metadata(),
            )
            for router_id in topology.routers
        }
        internal_links = [
            LinkSpec(
                src=link.src,
                dst=link.dst,
                latency=link.latency or link_latency or self.default_link_latency,
                bandwidth=link.bandwidth or bandwidth or self.default_bandwidth,
                bidirectional=link.bidirectional,
                weight=link.weight,
                link_type=link.link_type,
                src_outport=link.src_outport,
                dst_inport=link.dst_inport,
                metadata=default_metadata(link.metadata),
            )
            for link in topology.links
        ]
        return Chiplet(
            name=chiplet_name,
            topology_name=topology.name,
            role=role,
            routers=routers,
            internal_links=internal_links,
            metadata=default_metadata(
                {
                    **(metadata or {}),
                    "role": role,
                    "topology_template": topology.metadata.copy(),
                }
            ),
            endpoints_dirty=(role != "interposer"),
            last_invalidation_reason=(
                "New network created. Add endpoints before export."
                if role != "interposer"
                else "Interposer network created. Endpoints are not required."
            ),
        )

    def _invalidate_chiplet_endpoints(self, chiplet: Chiplet, reason: str) -> None:
        chiplet.endpoints.clear()
        chiplet.endpoints_dirty = True
        chiplet.last_invalidation_reason = reason

    def _serialize_internal_link(
        self, chiplet_name: str, index: int, link: LinkSpec
    ) -> Dict[str, Any]:
        payload = link.to_dict()
        payload["id"] = f"internal:{chiplet_name}:{index}"
        payload["scope"] = "internal"
        payload["chiplet_name"] = chiplet_name
        payload["index"] = index
        return payload

    def _serialize_inter_link(self, index: int, link: LinkSpec) -> Dict[str, Any]:
        payload = link.to_dict()
        payload["id"] = f"inter:{index}"
        payload["scope"] = "inter"
        payload["index"] = index
        return payload

    def _resolve_link_id(self, link_id: str) -> LinkSpec:
        if link_id.startswith("internal:"):
            _, chiplet_name, raw_index = link_id.split(":", 2)
            chiplet = self._require_chiplet(chiplet_name)
            index = int(raw_index)
            if index < 0 or index >= len(chiplet.internal_links):
                raise ValueError(f"Unknown link '{link_id}'.")
            return chiplet.internal_links[index]
        if link_id.startswith("inter:"):
            _, raw_index = link_id.split(":", 1)
            index = int(raw_index)
            if index < 0 or index >= len(self.inter_chiplet_links):
                raise ValueError(f"Unknown link '{link_id}'.")
            return self.inter_chiplet_links[index]
        raise ValueError(f"Unknown link '{link_id}'.")

    def is_garnet_standalone(self) -> bool:
        return self.backend == "garnet" and self.integration_mode == "standalone"

    def _normalize_testing_config(
        self, testing: Optional[Dict[str, Any]]
    ) -> Optional[Dict[str, Any]]:
        if not testing:
            return None
        if "synthetic" in testing or "injection_rate" in testing:
            testing = {
                "mode": "uniform_random",
                "uniform_random": {
                    "injection_rate": testing.get("injection_rate", 0.1),
                    "max_packets_per_src": testing.get("max_packets_per_src", -1),
                    "max_ticks": testing.get("max_ticks", 1000),
                },
                "specified_src_dest": {},
            }

        mode = str(testing.get("mode", "uniform_random")).strip() or "uniform_random"
        if mode not in {"uniform_random", "specified_src_dest"}:
            raise ValueError(
                "Testing mode must be 'uniform_random' or 'specified_src_dest'."
            )

        uniform_random = dict(testing.get("uniform_random", {}))
        specified = dict(testing.get("specified_src_dest", {}))

        injection_rate = float(uniform_random.get("injection_rate", 0.1))
        if injection_rate <= 0 or injection_rate > 1:
            raise ValueError("Testing injection_rate must be > 0 and <= 1.")
        max_packets_per_src = int(uniform_random.get("max_packets_per_src", -1))
        if max_packets_per_src == 0 or max_packets_per_src < -1:
            raise ValueError("Testing max_packets_per_src must be -1 or >= 1.")
        max_ticks = int(uniform_random.get("max_ticks", 1000))
        if max_ticks < 1:
            raise ValueError("Testing max_ticks must be >= 1.")

        src = str(specified.get("src", "")).strip()
        dest = str(specified.get("dest", "")).strip()
        num_flits = int(specified.get("num_flits", 1) or 1)
        send_interval = int(specified.get("send_interval", 1) or 1)
        if num_flits < 1:
            raise ValueError("Testing num_flits must be >= 1.")
        if send_interval < 1:
            raise ValueError("Testing send_interval must be >= 1.")

        return {
            "mode": mode,
            "uniform_random": {
                "injection_rate": injection_rate,
                "max_packets_per_src": max_packets_per_src,
                "max_ticks": max_ticks,
            },
            "specified_src_dest": {
                "src": src,
                "dest": dest,
                "num_flits": num_flits,
                "send_interval": send_interval,
            },
        }

    def _validate_testing_topology(self, testing: Dict[str, Any]) -> None:
        if not testing:
            return
        mode = testing.get("mode", "uniform_random")
        if mode != "specified_src_dest":
            return
        specified = testing.get("specified_src_dest", {})
        src = str(specified.get("src", "")).strip()
        dest = str(specified.get("dest", "")).strip()
        if not src or not dest:
            raise ValueError("Specify both src and dest routers for specified traffic.")
        allowed = set(self._testing_router_refs())
        if src not in allowed:
            raise ValueError(f"Testing src router '{src}' is not valid for this topology.")
        if dest not in allowed:
            raise ValueError(f"Testing dest router '{dest}' is not valid for this topology.")
        if src == dest:
            raise ValueError("Testing src and dest routers must be different.")

    def _testing_router_refs(self) -> List[str]:
        refs = []
        for chiplet_name, chiplet in self.chiplets.items():
            if chiplet.role == "interposer":
                continue
            for router_id in sorted(chiplet.routers.keys(), key=self._router_sort_key):
                refs.append(f"{chiplet_name}.{router_id}")
        return refs

    def _flat_router_map(self) -> Dict[Tuple[str, str], Tuple[str, str, RouterSpec]]:
        router_map = {}
        index = 0
        for chiplet_name, chiplet in self.chiplets.items():
            for local_router_id, router in chiplet.routers.items():
                router_map[(chiplet_name, local_router_id)] = (
                    f"{chiplet_name}.{local_router_id}",
                    f"r{index}",
                    router,
                )
                index += 1
        return router_map

    def _allocate_router_ids(
        self, chiplet: Chiplet, template_router_ids: Iterable[str]
    ) -> Dict[str, str]:
        used_numbers = []
        for router_id in chiplet.routers:
            suffix = router_id[1:] if router_id.startswith("R") else ""
            if suffix.isdigit():
                used_numbers.append(int(suffix))
        next_index = max(used_numbers) + 1 if used_numbers else len(chiplet.routers)
        return {
            router_id: f"R{next_index + offset}"
            for offset, router_id in enumerate(template_router_ids)
        }

    def _allocate_endpoint_id(self, prefix: str) -> str:
        return f"{prefix}_{self._next_endpoint_index(prefix)}"

    def _chiplet_visual_positions(self, chiplet: Chiplet) -> Dict[str, Dict[str, int]]:
        topology_meta = (
            chiplet.metadata.get("topology_template", {})
            if isinstance(chiplet.metadata, dict)
            else {}
        )
        topology_kind = topology_meta.get("family") or topology_meta.get("topology", "")
        router_ids = sorted(chiplet.routers.keys(), key=self._router_sort_key)

        if topology_kind == "mesh":
            length = int(topology_meta.get("length", 0) or 0)
            width = int(topology_meta.get("width", 0) or 0)
            if length > 0 and width > 0 and length * width == len(router_ids):
                positions = {}
                for row in range(length):
                    for col in range(width):
                        router_id = f"R{row * width + col}"
                        if router_id in chiplet.routers:
                            positions[router_id] = {
                                "x": col * 170,
                                "y": row * 110,
                            }
                if len(positions) == len(router_ids):
                    return positions

        if topology_kind == "line":
            return {
                router_id: {"x": index * 170, "y": 120}
                for index, router_id in enumerate(router_ids)
            }

        if topology_kind == "star":
            if not router_ids:
                return {}
            center = router_ids[0]
            positions = {center: {"x": 220, "y": 180}}
            outer = router_ids[1:]
            count = max(1, len(outer))
            for index, router_id in enumerate(outer):
                angle = (2 * math.pi * index) / count
                positions[router_id] = {
                    "x": int(220 + 170 * math.cos(angle)),
                    "y": int(180 + 120 * math.sin(angle)),
                }
            return positions

        if topology_kind == "ring":
            count = max(1, len(router_ids))
            return {
                router_id: {
                    "x": int(220 + 170 * math.cos((2 * math.pi * index) / count)),
                    "y": int(180 + 120 * math.sin((2 * math.pi * index) / count)),
                }
                for index, router_id in enumerate(router_ids)
            }

        return {
            router_id: {
                "x": (index % 4) * 170,
                "y": (index // 4) * 110,
            }
            for index, router_id in enumerate(router_ids)
        }

    def _router_sort_key(self, router_id: str) -> Tuple[int, str]:
        if router_id.startswith("R") and router_id[1:].isdigit():
            return (int(router_id[1:]), router_id)
        return (10**9, router_id)

    def _visual_router_id(self, flat_router_id: str) -> str:
        if flat_router_id.startswith("r") and flat_router_id[1:].isdigit():
            return f"R{int(flat_router_id[1:])}"
        return flat_router_id.upper()

    def _ensure_chiplet_name_allowed(self, chiplet_name: str) -> None:
        if self.imported_chiplet_spec is None:
            return
        if chiplet_name not in self.imported_chiplet_spec.chiplets:
            allowed = ", ".join(sorted(self.imported_chiplet_spec.chiplets))
            raise ValueError(
                f"Network '{chiplet_name}' is not declared by the imported chiplet spec. "
                f"Allowed networks: {allowed}."
            )

    def _ensure_interconnect_allowed(self, left_chiplet: str, right_chiplet: str) -> None:
        if self.imported_chiplet_spec is None:
            return
        allowed = {
            tuple(sorted(pair))
            for pair in self.imported_chiplet_spec.allowed_interconnections
        }
        if allowed and tuple(sorted((left_chiplet, right_chiplet))) not in allowed:
            raise ValueError(
                f"Interconnection '{left_chiplet}<->{right_chiplet}' is not allowed by the imported chiplet spec."
            )

    def _constraint_for_chiplet(
        self, chiplet_name: str
    ) -> Optional[ImportedChipletConstraint]:
        if self.imported_chiplet_spec is None:
            return None
        return self.imported_chiplet_spec.chiplets.get(chiplet_name)

    def _ensure_endpoint_quota(
        self,
        chiplet_name: str,
        endpoint_name: str,
        endpoint_type: str,
        router_id: Optional[str],
    ) -> None:
        constraint = self._constraint_for_chiplet(chiplet_name)
        if constraint is None:
            return
        role = self._normalized_endpoint_role(endpoint_name, endpoint_type)
        chiplet = self.chiplets[chiplet_name]
        existing_count = sum(
            1
            for endpoint in chiplet.endpoints.values()
            if self._normalized_endpoint_role(endpoint.id, endpoint.endpoint_type) == role
        )
        limit = {
            "l1": constraint.l1_count,
            "l2": constraint.l2_count,
            "dir": constraint.dir_count,
        }.get(role)
        if limit is not None and existing_count >= limit:
            raise ValueError(
                f"Network '{chiplet_name}' already reached its imported {role.upper()} limit of {limit}."
            )

    def _normalized_endpoint_role(self, endpoint_name: str, endpoint_type: str) -> str:
        name = endpoint_name.lower()
        etype = endpoint_type.lower()
        for role in ("l1", "l2", "dir", "mem"):
            if name.startswith(role) or etype.startswith(role):
                return "dir" if role == "mem" else role
        return etype

    def _next_endpoint_index(self, prefix: str) -> int:
        used = []
        base = prefix.lower()
        for chiplet in self.chiplets.values():
            for endpoint in chiplet.endpoints.values():
                endpoint_id = endpoint.id.lower()
                if not endpoint_id.startswith(f"{base}_"):
                    continue
                suffix = endpoint_id[len(base) + 1 :]
                if suffix.isdigit():
                    used.append(int(suffix))
        return max(used) + 1 if used else 0

    def _is_endpoint_role_name(self, endpoint_name: str) -> bool:
        base = endpoint_name.lower()
        return base in {"l1", "l2", "dir", "mem", "inject", "eject"}

    def _standalone_terminal_profile(self, endpoint_type: str) -> str:
        role = endpoint_type.lower()
        if role.startswith("l1"):
            return "l1_like"
        if role.startswith("l2"):
            return "l2_like"
        if role.startswith(("dir", "mem")):
            return "dir_like"
        return "generic"

    def _count_role(self, endpoints, role: str) -> int:
        role = role.lower()
        if role == "inject":
            return sum(1 for endpoint in endpoints if self._is_injection_endpoint(endpoint))
        if role == "eject":
            return sum(1 for endpoint in endpoints if self._is_ejection_endpoint(endpoint))
        if role == "memory":
            return sum(
                1
                for endpoint in endpoints
                if endpoint.id.lower().startswith(("dir", "mem"))
                or endpoint.endpoint_type in ("memory", "dir", "mem")
            )
        return sum(1 for endpoint in endpoints if endpoint.id.lower().startswith(role))

    def _is_injection_endpoint(self, endpoint: EndpointSpec) -> bool:
        endpoint_id = endpoint.id.lower()
        endpoint_type = endpoint.endpoint_type.lower()
        return endpoint_type in ("inject", "injection") or endpoint_id.startswith(
            ("inject_", "inj_", "injection_")
        )

    def _is_ejection_endpoint(self, endpoint: EndpointSpec) -> bool:
        endpoint_id = endpoint.id.lower()
        endpoint_type = endpoint.endpoint_type.lower()
        return endpoint_type in ("eject", "ejection") or endpoint_id.startswith(
            ("eject_", "ej_", "ejection_")
        )

    def _populate_flat_garnet_endpoints(
        self,
        flat: FlatNetwork,
        router_map: Dict[Tuple[str, str], Tuple[str, str, RouterSpec]],
    ) -> None:
        injections: List[EndpointSpec] = []
        ejections: List[EndpointSpec] = []

        for chiplet in self.chiplets.values():
            for endpoint in chiplet.endpoints.values():
                if self._is_injection_endpoint(endpoint):
                    injections.append(endpoint)
                elif self._is_ejection_endpoint(endpoint):
                    ejections.append(endpoint)

        if not injections or not ejections:
            return

        for l1_index, endpoint in enumerate(injections):
            chiplet_name = self._chiplet_name_for_endpoint(endpoint.id)
            flat.attach_endpoint(
                f"l1_{l1_index}",
                router_map[(chiplet_name, endpoint.attach_to)][1],
                endpoint_type="l1",
                metadata=endpoint.metadata.copy(),
            )

        l2_source = ejections[0]
        l2_chiplet = self._chiplet_name_for_endpoint(l2_source.id)
        flat.attach_endpoint(
            "l2_0",
            router_map[(l2_chiplet, l2_source.attach_to)][1],
            endpoint_type="l2",
            metadata=l2_source.metadata.copy(),
        )

        dir_source = ejections[-1]
        dir_chiplet = self._chiplet_name_for_endpoint(dir_source.id)
        flat.attach_endpoint(
            "dir_0",
            router_map[(dir_chiplet, dir_source.attach_to)][1],
            endpoint_type="dir",
            metadata=dir_source.metadata.copy(),
        )

    def _populate_flat_garnet_standalone_endpoints(
        self,
        flat: FlatNetwork,
        router_map: Dict[Tuple[str, str], Tuple[str, str, RouterSpec]],
    ) -> None:
        l1_endpoints: List[Tuple[str, EndpointSpec]] = []
        for chiplet_name, chiplet in self.chiplets.items():
            if chiplet.role == "interposer":
                continue
            for endpoint in chiplet.endpoints.values():
                if (
                    self._normalized_endpoint_role(endpoint.id, endpoint.endpoint_type)
                    == "l1"
                ):
                    l1_endpoints.append((chiplet_name, endpoint))

        l1_endpoints.sort(key=lambda item: (item[0], item[1].id))
        if not l1_endpoints:
            raise ValueError(
                "Garnet_standalone export requires at least one L1 endpoint. "
                "Standalone mode ignores user-provided L2 and dir endpoints."
            )

        for index, (chiplet_name, endpoint) in enumerate(l1_endpoints):
            flat_router_id = router_map[(chiplet_name, endpoint.attach_to)][1]
            endpoint_metadata = endpoint.metadata.copy()
            flat.attach_endpoint(
                f"l1_{index}",
                flat_router_id,
                endpoint_type="l1",
                metadata=endpoint_metadata,
            )
            flat.attach_endpoint(
                f"dir_{index}",
                flat_router_id,
                endpoint_type="dir",
                metadata={
                    **endpoint_metadata,
                    "generated_from": endpoint.id,
                    "purpose": "standalone_destination",
                },
            )

    def _populate_flat_garnet_endpoints_for_testing(
        self,
        flat: FlatNetwork,
        router_map: Dict[Tuple[str, str], Tuple[str, str, RouterSpec]],
    ) -> None:
        chiplet_router_entries: List[Tuple[str, str, str]] = []
        for chiplet_name, chiplet in self.chiplets.items():
            if chiplet.role == "interposer":
                continue
            for router_id in sorted(chiplet.routers.keys(), key=self._router_sort_key):
                chiplet_router_entries.append(
                    (chiplet_name, router_id, router_map[(chiplet_name, router_id)][1])
                )

        for index, (_, _, flat_router_id) in enumerate(chiplet_router_entries):
            flat.attach_endpoint(
                f"testing_inject_{index}",
                flat_router_id,
                endpoint_type="inject",
                metadata={
                    "hidden": True,
                    "purpose": "testing_source",
                    "testing_profile": "uniform_random",
                },
            )
        for index, (_, _, flat_router_id) in enumerate(chiplet_router_entries):
            flat.attach_endpoint(
                f"testing_dir_{index}",
                flat_router_id,
                endpoint_type="dir",
                metadata={
                    "hidden": True,
                    "purpose": "testing_destination",
                    "testing_profile": "uniform_random",
                },
            )

    def _chiplet_name_for_endpoint(self, endpoint_id: str) -> str:
        for chiplet_name, chiplet in self.chiplets.items():
            if endpoint_id in chiplet.endpoints:
                return chiplet_name
        raise ValueError(f"Endpoint '{endpoint_id}' does not belong to any network.")

    def _require_chiplet(self, chiplet_name: str) -> Chiplet:
        if chiplet_name not in self.chiplets:
            raise ValueError(f"Unknown chiplet '{chiplet_name}'.")
        return self.chiplets[chiplet_name]

    def _normalized_network_role(self, role: str) -> str:
        normalized = (role or "chiplet").strip().lower()
        if normalized not in {"chiplet", "interposer"}:
            raise ValueError("Network role must be either 'chiplet' or 'interposer'.")
        return normalized

    def _require_router(self, chiplet_name: str, router_id: str) -> None:
        chiplet = self._require_chiplet(chiplet_name)
        if router_id not in chiplet.routers:
            raise ValueError(
                f"Unknown router '{router_id}' in chiplet '{chiplet_name}'."
            )

    def _validate_chiplet(self, chiplet_name: str, chiplet: Chiplet) -> None:
        router_ids = set(chiplet.routers.keys())
        if not router_ids:
            raise ValueError(f"Chiplet '{chiplet_name}' has no routers.")
        adjacency = {router_id: set() for router_id in router_ids}
        for link in chiplet.internal_links:
            if link.src not in router_ids or link.dst not in router_ids:
                raise ValueError(
                    f"Chiplet '{chiplet_name}' contains an invalid internal link "
                    f"'{link.src}->{link.dst}'."
                )
            adjacency[link.src].add(link.dst)
            adjacency[link.dst].add(link.src)
        stack = [next(iter(router_ids))]
        seen = set()
        while stack:
            router_id = stack.pop()
            if router_id in seen:
                continue
            seen.add(router_id)
            stack.extend(adjacency[router_id] - seen)
        if seen != router_ids:
            raise ValueError(
                f"Chiplet '{chiplet_name}' is not internally connected. Missing: "
                + ", ".join(sorted(router_ids - seen))
            )
        for endpoint in chiplet.endpoints.values():
            if endpoint.attach_to not in router_ids:
                raise ValueError(
                    f"Endpoint '{endpoint.id}' in chiplet '{chiplet_name}' attaches "
                    f"to unknown router '{endpoint.attach_to}'."
                )
