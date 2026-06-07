# Maintained examples

This directory now keeps only maintained user-facing examples.

Structure:

- `chiplet/`
  Import and restriction examples for chiplet-side specifications.
- `projects/`
  Complete project builders that export runnable network-api designs.
  The main maintained standalone generator is
  `projects/generate_kite_topologies.py`.

Removed:

- old one-off topology adapters
- legacy `user_config*.py` files
- duplicate trace wrappers for single demo cases
- baseline ring/star runner scripts that are no longer part of the active flow
