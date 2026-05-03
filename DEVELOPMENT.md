# Development Guide

This guide is for day-to-day work on the network builder and visualization
workflow. Build details and repo setup stay in:

- [/home/raymond9231/gem5/network_api_baseline/README.md](/home/raymond9231/gem5/network_api_baseline/README.md)

## Package layout

```text
network_api_baseline/
  core/
    common.py
    types.py
    template.py
    project.py
    visualization.py
    flit_trace.py
    chiplet_spec.py
  topologies/
    ring.py
    line.py
    mesh.py
    star.py
  gem5/
    adapter.py
    lowering.py
    runtime/
      common.py
      run_exported_network.py
      garnet_standalone_trace.py
      topologies/
        ExportedNetwork.py
  examples/
    chiplet/
      chiplet_spec_example.json
      import_chiplet_spec_demo.py
    projects/
      create_four_chiplet_interposer_project.py
      create_four_chiplet_chain_interposer_project.py
      four_chiplet_one_interposer_network_api.py
  model.py
  builders.py
  config.py
  config.json
  web/
    app.py
    store.py
    static/
      index.html
      trace_demo.html
```

What each part does:

- `topologies/`
  Stores reusable router-only topology templates. These files define fixed
  router connections only. They do not define `L1`, `L2`, `dir`, memory, or CPU
  assumptions.
- `core/project.py`
  Defines `ChipletSystem`, which composes chiplets, endpoints, and
  inter-chiplet links.
- `core/visualization.py`
  Generates DOT graph text for chiplet previews, add-on previews, and the full
  system graph.
- `model.py`
  Keeps the older flat graph API that is still used for gem5 lowering.
- `gem5/`
  Holds the gem5-facing lowering logic and runtime entry points. This isolates
  backend glue from the user-facing API layer.
- `config.json`
  User-editable path and runtime defaults. Relative paths are resolved from the
  location of `config.json`.
- `examples/`
  Keeps only maintained examples. Legacy one-off configs and obsolete topology
  adapters have been removed.

## Core workflow

The normal workflow is:

1. build or edit a network project
2. export it into Python and visualization artifacts
3. validate or run it through gem5
4. inspect the structure and trace views in the browser

You can do this either from Python examples or from the web UI.

## Helper CLI

There is a single helper entry point for common operations:

```bash
python3 -m network_api_baseline.helper --help
python3 -m network_api_baseline.helper --show-config
python3 -m network_api_baseline.helper --patch
python3 -m network_api_baseline.helper --unpatch
python3 -m network_api_baseline.helper --launch
```

It uses the same [config.json](/home/raymond9231/gem5/network_api_baseline/config.json)
file as the rest of the package.

If you want a cleaner shell command for the current terminal, add the package
`bin/` directory to `PATH`:

```bash
export PATH="/home/raymond9231/gem5/network_api_baseline/bin:$PATH"
```

Or faster, source the activation script:

```bash
source /home/raymond9231/gem5/network_api_baseline/activate.sh
```

Then you can run:

```bash
netapi --help
netapi --show-config
netapi --patch
netapi --unpatch
netapi --launch
```

## Network tutorials

### 1. Build a simple network from a topology template

The topology modules under:

- [/home/raymond9231/gem5/network_api_baseline/topologies](/home/raymond9231/gem5/network_api_baseline/topologies)

define router-only structures. They do not hardcode cache or memory semantics.

Typical pattern:

```python
from network_api_baseline.core.project import ChipletSystem

project = ChipletSystem(
    name="demo_ring",
    backend="simple",
    default_link_latency=2,
    default_router_latency=1,
    default_bandwidth=32,
)

project.add_network(
    name="A",
    role="chiplet",
    topology="ring",
    nodes=4,
)
```

The main idea is:

- topology describes router connectivity
- endpoint attachment is added later
- inter-network links are added separately

### 2. Compose chiplets and interposers

For a multi-network system, create separate networks and connect them at the
project level.

Examples live under:

- [/home/raymond9231/gem5/network_api_baseline/examples/projects](/home/raymond9231/gem5/network_api_baseline/examples/projects)

The maintained reference example is:

- [/home/raymond9231/gem5/network_api_baseline/examples/projects/four_chiplet_one_interposer_network_api.py](/home/raymond9231/gem5/network_api_baseline/examples/projects/four_chiplet_one_interposer_network_api.py)

This demonstrates:

- four chiplets
- one interposer
- two stacks
- explicit inter-network links

### 3. Attach endpoints

Endpoint attachment is semantic. The API keeps endpoint meaning separate from
router topology.

Typical endpoint types are:

- `l1`
- `l2`
- `dir`
- `mem`

The same semantic project may later be lowered differently for:

- normal gem5 execution
- Garnet standalone synthetic traffic

That separation is intentional.

### 4. Export artifacts

Exports are written under:

- `output_root/<project name>/`

Typical outputs are:

- `project.json`
- `generated_network.py`
- `visualization_topology.json`

These are the bridge between the user-facing API and gem5/runtime tooling.

## Visualization tutorials

### 1. Launch the UI

```bash
source /home/raymond9231/gem5/network_api_baseline/activate.sh
netapi --launch
```

The UI supports:

- project creation and loading
- network construction
- endpoint attachment
- inter-network links
- stack editing
- validation
- trace viewing

### 2. Structural views

There are several visualization modes:

- composed preview
- gem5-mapped preview
- stack view

Use them for different questions:

- composed preview: full API-level structure
- gem5-mapped preview: flattened runtime-facing structure
- stack view: high-level package/layer organization

### 3. Flit-trace views

The trace viewer combines:

- full-system overview
- current-network router view
- interconnect views
- higher-level stacked overview
- router-side directional inspection

The viewer uses:

- `visualization_topology.json`
- per-run flit trace logs under the run directory

### 4. Focused flits and intervals

Trace defaults are controlled by:

- [/home/raymond9231/gem5/network_api_baseline/config.json](/home/raymond9231/gem5/network_api_baseline/config.json)

Relevant keys:

- `trace.busiest_interval_ticks`
- `trace.focused_flit_limit`
- `visualization.focused_flit_limit`

These control:

- how the busiest interval is chosen
- how many flits are selected for focused views

## Validation and runtime

In the web UI, `Validate` goes further than local structural checks:

- exports the current project
- runs a real gem5 instantiation through the exported-network runner
- executes a small threaded test program
- writes runtime output under:
  - `<output_root>/<project name>/gem5_validate`

The flit trace viewer consumes:

- `<output_root>/<project name>/visualization_topology.json`

and each trace run writes its own log file inside its own run directory.

## Exported run path

Run the exported network with:

```bash
cd /path/to/gem5
./build/X86/gem5.opt \
  -d <output_root>/<project name>_runtime \
  network_api_baseline/gem5/runtime/run_exported_network.py \
  --network-config <output_root>/<project name>/generated_network.py \
  --cmd /path/to/gem5/tests/test-progs/threads/bin/x86/linux/threads
```

The runner automatically infers:

- `--num-cpus` from exported `L1` endpoints
- `--num-l2caches` from exported `L2` endpoints
- `--num-dirs` from exported memory-side endpoints

## Current maintained examples

Project examples:

- [/home/raymond9231/gem5/network_api_baseline/examples/projects/create_four_chiplet_interposer_project.py](/home/raymond9231/gem5/network_api_baseline/examples/projects/create_four_chiplet_interposer_project.py)
- [/home/raymond9231/gem5/network_api_baseline/examples/projects/create_four_chiplet_chain_interposer_project.py](/home/raymond9231/gem5/network_api_baseline/examples/projects/create_four_chiplet_chain_interposer_project.py)
- [/home/raymond9231/gem5/network_api_baseline/examples/projects/four_chiplet_one_interposer_network_api.py](/home/raymond9231/gem5/network_api_baseline/examples/projects/four_chiplet_one_interposer_network_api.py)

Chiplet-input examples:

- [/home/raymond9231/gem5/network_api_baseline/examples/chiplet/chiplet_spec_example.json](/home/raymond9231/gem5/network_api_baseline/examples/chiplet/chiplet_spec_example.json)
- [/home/raymond9231/gem5/network_api_baseline/examples/chiplet/import_chiplet_spec_demo.py](/home/raymond9231/gem5/network_api_baseline/examples/chiplet/import_chiplet_spec_demo.py)
