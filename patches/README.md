# Native gem5 patch

This directory contains the minimal native gem5 patch required for Garnet flit
movement tracing.

Default target tree:

- `/home/raymond9231/gem5-pure`

The default target comes from:

- [/home/raymond9231/gem5/network_api_baseline/config.json](/home/raymond9231/gem5/network_api_baseline/config.json)

Specifically:

- `gem5_patch_root`
- `gem5_build`

Files touched by the patch:

- `src/mem/ruby/network/garnet/CrossbarSwitch.cc`
- `src/mem/ruby/network/garnet/GarnetNetwork.cc`
- `src/mem/ruby/network/garnet/GarnetNetwork.hh`
- `src/mem/ruby/network/garnet/GarnetNetwork.py`
- `src/mem/ruby/network/garnet/InputUnit.cc`
- `src/mem/ruby/network/garnet/NetworkInterface.cc`
- `src/mem/ruby/network/garnet/SwitchAllocator.cc`

Apply:

```bash
cd /home/raymond9231/gem5
bash network_api_baseline/patches/apply_native_garnet_flit_trace.sh
```

Remove:

```bash
cd /home/raymond9231/gem5
bash network_api_baseline/patches/remove_native_garnet_flit_trace.sh
```

Default native build command after applying:

```bash
cd /home/raymond9231/gem5-pure
scons build/NULL/gem5.debug PROTOCOL=Garnet_standalone
```
