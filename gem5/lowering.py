from typing import Dict

from ..model import Network


class Gem5SimpleTopologyLowerer:
    def __init__(self, controllers):
        self.controllers = list(controllers)

    def lower(self, network: Network):
        network.validate()

        if (
            getattr(network, "backend", None) == "garnet"
            and getattr(network, "integration_mode", None) == "standalone"
        ):
            endpoint_groups = self._group_endpoints_for_standalone(network)
            controller_groups = self._group_controllers_for_standalone()
            controller_map = {}
            for group_name, endpoints in endpoint_groups.items():
                controllers = controller_groups.get(group_name, [])
                if len(endpoints) > len(controllers):
                    raise ValueError(
                        f"Standalone controller group mismatch for '{group_name}': "
                        f"{len(endpoints)} endpoints vs {len(controllers)} controllers."
                    )
                for endpoint, controller in zip(endpoints, controllers):
                    controller_map[endpoint.id] = controller
            return {
                "routers": [router.to_dict() for router in network.routers.values()],
                "endpoints": [endpoint.to_dict() for endpoint in network.endpoints.values()],
                "links": [link.to_dict() for link in network.links],
                "controller_map": controller_map,
            }

        if len(network.endpoints) != len(self.controllers):
            raise ValueError(
                "Number of endpoints must match number of gem5 controllers. "
                f"Got {len(network.endpoints)} endpoints and "
                f"{len(self.controllers)} controllers."
            )

        endpoint_groups = self._group_endpoints(network)
        controller_groups = self._group_controllers()
        controller_map = {}

        for group_name, endpoints in endpoint_groups.items():
            controllers = controller_groups.get(group_name, [])
            if len(endpoints) != len(controllers):
                raise ValueError(
                    f"Controller group mismatch for '{group_name}': "
                    f"{len(endpoints)} endpoints vs {len(controllers)} controllers."
                )
            for endpoint, controller in zip(endpoints, controllers):
                controller_map[endpoint.id] = controller

        return {
            "routers": [router.to_dict() for router in network.routers.values()],
            "endpoints": [endpoint.to_dict() for endpoint in network.endpoints.values()],
            "links": [link.to_dict() for link in network.links],
            "controller_map": controller_map,
        }

    def _group_endpoints(self, network: Network):
        groups = {"l1": [], "l2": [], "dir": [], "dma": [], "other": []}
        for endpoint in network.endpoints.values():
            groups[self._classify_endpoint(endpoint)].append(endpoint)
        return groups

    def _group_endpoints_for_standalone(self, network: Network):
        groups = {"l1": [], "dir": [], "dma": [], "other": []}
        for endpoint in network.endpoints.values():
            classification = self._classify_endpoint(endpoint)
            if classification == "l2":
                classification = "dir"
            if classification not in groups:
                classification = "other"
            groups[classification].append(endpoint)
        return groups

    def _group_controllers(self):
        groups = {"l1": [], "l2": [], "dir": [], "dma": [], "other": []}
        for controller in self.controllers:
            groups[self._classify_controller(controller)].append(controller)
        return groups

    def _group_controllers_for_standalone(self):
        groups = {"l1": [], "dir": [], "dma": [], "other": []}
        for controller in self.controllers:
            classification = self._classify_controller(controller)
            if classification == "l2":
                classification = "dir"
            if classification not in groups:
                classification = "other"
            groups[classification].append(controller)
        return groups

    def _classify_endpoint(self, endpoint):
        endpoint_id = endpoint.id.lower()
        if endpoint_id.startswith("l1"):
            return "l1"
        if endpoint_id.startswith("testing_inject") or endpoint.endpoint_type == "inject":
            return "l1"
        if endpoint_id.startswith("l2"):
            return "l2"
        if (
            endpoint_id.startswith("dir")
            or endpoint_id.startswith("mem")
            or endpoint_id.startswith("testing_dir")
            or endpoint.endpoint_type == "dir"
        ):
            return "dir"
        if endpoint_id.startswith("dma"):
            return "dma"
        if endpoint.endpoint_type == "memory":
            return "dir"
        return "other"

    def _classify_controller(self, controller):
        type_name = getattr(controller, "type", controller.__class__.__name__).lower()
        if "l1cache_controller" in type_name or "l1_cntrl" in type_name:
            return "l1"
        if "l2cache_controller" in type_name or "l2_cntrl" in type_name:
            return "l2"
        if "directory_controller" in type_name or "dir_cntrl" in type_name:
            return "dir"
        if "dma_controller" in type_name or "dma_cntrl" in type_name:
            return "dma"
        return "other"


def lower_to_gem5_simple(network: Network, controllers):
    return network.lower_to(Gem5SimpleTopologyLowerer(controllers))
