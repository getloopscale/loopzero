# loopzero-host

## 0.1.1

### Minor Changes

- A `loopzero-host/service` backend has `follow`, which hands over what the service logs from now on: the user journal on systemd, the log file on launchd and Task Scheduler. `followFile` does the same for any file, and `createSystemdBackend` is exported.

### Patch Changes

- `backup` leaves out a file that was listed and is gone when its turn to be copied comes, and goes on. A backup of a running instance used to fail with `ENOENT` on a writer's temporary file (#19).
