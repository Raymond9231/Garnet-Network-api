from pathlib import Path

from network_api_baseline import ChipletSystem, load_chiplet_spec, ring


root = Path("/home/raymond9231/gem5/network_api_baseline/examples/chiplet")
spec_path = root / "chiplet_spec_example.json"

project = ChipletSystem(
    name="imported_chiplet_constraints_demo",
    backend="simple",
    integration_mode="ruby",
)
project.import_chiplet_spec(spec_path)

project.create_chiplet("A", ring(4, latency=2, bandwidth=32))
project.create_chiplet("B", ring(4, latency=2, bandwidth=32))

project.attach_endpoint("A", "l1", ["R0", "R1", "R2", "R3"], endpoint_type="l1")
project.attach_endpoint("A", "l2", "R3", endpoint_type="l2")
project.attach_endpoint("A", "dir", "R3", endpoint_type="dir")

project.attach_endpoint("B", "l1", ["R0", "R1", "R2", "R3"], endpoint_type="l1")
project.attach_endpoint("B", "l2", "R3", endpoint_type="l2")
project.attach_endpoint("B", "dir", "R3", endpoint_type="dir")

project.connect_chiplets("A", "R2", "B", "R0", latency=6, bandwidth=16)
project.validate()

print("Imported constraints:")
print(load_chiplet_spec(spec_path).to_dict())
print()
print("Project validates under imported chiplet restrictions.")
