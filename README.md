# Network API Baseline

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

- [/home/raymond9231/gem5/network_api_baseline/config.json](/home/raymond9231/gem5/network_api_baseline/config.json)

The most important keys are:

- `gem5_root`
- `gem5_patch_root`
- `gem5_bin`
- `gem5_build`
- `output_root`

## Quick start

Activate the helper command in the current terminal:

```bash
source /home/raymond9231/gem5/network_api_baseline/activate.sh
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
  - [/home/raymond9231/gem5/network_api_baseline/DEVELOPMENT.md](/home/raymond9231/gem5/network_api_baseline/DEVELOPMENT.md)
- Native patch details:
  - [/home/raymond9231/gem5/network_api_baseline/patches/README.md](/home/raymond9231/gem5/network_api_baseline/patches/README.md)

The development guide focuses on:

- building networks from topology templates
- composing chiplets and interposers
- attaching endpoints
- exporting to gem5
- using the visualization and flit-trace workflow
