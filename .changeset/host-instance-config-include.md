---
'loopzero-host': minor
---

An instance configuration file can now read other files with `include "<path>"` lines. A relative path resolves against the directory of the file that holds the line, includes nest up to `MAX_INCLUDE_DEPTH` (10) levels, and lines apply in order, so a later definition of a key replaces an earlier one. A missing file, a cycle, a nest too deep or a malformed include line throws `InstanceConfigIncludeError`, which names the file and line of the include. The new `files(path)` lists the configuration file and every file it includes. `audit` checks the mode of each included file and its directory, and `watch` also reloads when an included file changes.
