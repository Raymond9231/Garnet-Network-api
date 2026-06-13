# Network Builder API and Visualization Tool

## Current Status

This repository currently has two major surfaces:

- the **builder API**
- the **visualization tool**

They are not at the same maturity level.

### Builder API

What has been met:

- building multi-chiplet and interposer projects and saving them as valid API projects
- composing systems from reusable router-only templates such as `mesh`, `ring`, `line`, and `star`
- **New:** composing from a `dot` template for a single-router starting point
- extending existing chiplets and adding intra-chiplet or inter-chiplet links
- attaching endpoint roles such as `l1`, `l2`, `dir`, and `mem`
- preserving stack metadata for vertically organized packages
- loading saved projects from `output/`
- exporting:
  - `project.json`
  - `generated_network.py`
  - `visualization_topology.json`
- preserving chiplet, interconnect, endpoint, role, and stack metadata in saved projects
- supporting gem5/Garnet-oriented export flows
- supporting helper-based conversion and trace publishing workflows
- supporting explicit link latency, bandwidth, and weight in the code-side project model
- **New:** selecting links in the web UI and editing link latency, bandwidth, and weight there
- **New:** running Garnet_standalone testing configurations from the web UI, including uniform-random and specified source/destination traffic modes

What has not been fully met:

- the web UI is still template-driven rather than a full arbitrary-topology editor
- ~~direct link-weight editing is not exposed in the web UI even though the code API supports it~~
- builder validation is still light compared with a full topology regression suite
- no formal automated test suite for builder correctness
- no guarantee that every arbitrary external/generated topology can be reconstructed into a semantically complete project
- no single end-to-end validation command that proves all builder workflows

### Visualization Tool

What has been met:

- loading saved topology projects
- loading published trace runs
- filtering trace runs by selected topology
- supporting multiple runs for the same topology as separate selectable entries
- reading both raw trace logs and `.visual.json` bundles
- **New:** discovering raw trace files placed directly inside a saved project's output-topology folder, without a required pre-conversion step
- showing focused replay, overall replay, event details, and router/chiplet inspection
- showing system-level and chiplet-level views useful for chiplet traffic debugging
- **New:** focused replay filtering by interval bucket and source/destination chiplet before selecting up to 10 example flits
- **New:** trace management status indicators that distinguish usable traces, format problems, and topology-mismatch warnings

What has not been fully met:

- ~~arbitrary packet/flit selection is not exposed directly in the UI; focused replay still depends on sampled flits from the busiest interval~~
- focused replay still works through a capped sampled set rather than a fully arbitrary flit picker; the UI now narrows that sample by selected interval bucket and chiplet-to-chiplet direction
- ~~the visualization UI is a viewer, not a run-control surface for launching or sweeping experiments~~
- the web tool can launch configured Garnet_standalone tests, but it is still not a general experiment manager for broad sweeps
- topology structure is not yet rendered robustly enough in all cases
- there are no automated frontend or visual regression tests
- ~~the trace UI still depends on published run wrappers under the API `output/` root~~

### Practical Summary

- the **code-side builder/export path** is already strong enough for nontrivial chiplet systems
- the **web builder** is practical for structured composition work, but not yet a fully general chiplet-topology editor
- the **trace ingestion side** is functional, and now accepts both published runs and project-folder raw traces
- the **visualization side** is useful for inspection and debugging, with stronger focused filtering and basic testing/run integration, but it is still limited for exhaustive packet-level analysis
- if you are debugging correctness, separate builder/export issues from visualization limitations before assuming the topology or trace bundle is wrong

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

Then update, if auto-detection is not sufficient for your layout:

- [config.json](config.json)

Project location is auto-detected from the checkout itself. The toolkit no
longer assumes it is installed as an add-on inside a gem5 source tree.
For common layouts, `gem5_root`, `gem5_patch_root`, and `gem5_bin` can also be
auto-detected.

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
