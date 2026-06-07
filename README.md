# Network Builder API and Visualization Tool

`network_api_baseline` is a standalone package for:

- building chiplet and interposer network topologies
- exporting those topologies into gem5/Garnet
- running validation and synthetic traffic experiments
- visualizing network structure and flit movement in the browser

## Before you start

This project targets **gem5 v22.1.0.0**.

If you do not already have a matching gem5 tree:

```bash
git clone https://gem5.googlesource.com/public/gem5 /path/to/gem5
cd /path/to/gem5
git checkout v22.1.0.0
```

If you want a separate clean tree for the native Garnet patch flow:

```bash
git clone https://gem5.googlesource.com/public/gem5 /path/to/gem5-pure
cd /path/to/gem5-pure
git checkout v22.1.0.0
```

Then update:

- [config.json](config.json)

The most important keys are:

- `gem5_root`
- `gem5_patch_root`
- `gem5_bin`
- `gem5_build`
- `output_root`

## Quick start

Activate the helper command in the current terminal:

```bash
source ./activate.sh
```

Check the resolved configuration:

```bash
netapi --show-config
```

Launch the web UI:

```bash
netapi --launch
```

## Common commands

```bash
netapi --help
netapi --show-config
netapi --patch
netapi --unpatch
netapi --launch
```

## Helper scripts

Two root-level helpers are included for project/trace management:

- `convert_topology_to_api_project.py`
  - converts a topology source (`generated_network.py`, `project.json`,
    `visualization_topology.json`, or an existing project folder) into a valid
    API-loadable project under `output/`
- `manage_topology_trace_logs.py`
  - publishes, lists, and removes UI-visible trace runs for a chosen project

Examples:

```bash
python3 convert_topology_to_api_project.py /path/to/generated_network.py --name my_project
python3 manage_topology_trace_logs.py add --project my_project --source /path/to/run_dir --run-label ir_0.1500
python3 manage_topology_trace_logs.py list --project my_project
```

## Native gem5 patch flow

Apply the native Garnet flit-trace patch:

```bash
netapi --patch
```

Build the clean gem5 tree:

```bash
cd /path/to/gem5-pure
scons build/NULL/gem5.debug PROTOCOL=Garnet_standalone
```

Remove the patch later if needed:

```bash
netapi --unpatch
```

## Project layout

```text
network_api_baseline/
  core/
  topologies/
  gem5/
  web/
  examples/
  patches/
  config.py
  config.json
  helper.py
```

## Further documentation

- Tutorial and development guide:
  - [DEVELOPMENT.md](DEVELOPMENT.md)
- Native patch details:
  - [patches/README.md](patches/README.md)

The development guide focuses on:

- building networks from topology templates
- composing chiplets and interposers
- attaching endpoints
- exporting to gem5
- using the visualization and flit-trace workflow
