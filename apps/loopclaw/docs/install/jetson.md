# LoopClaw on an NVIDIA Jetson

A Jetson runs LoopClaw with the ordinary Linux install. This page lists what is specific to the
board: the 64-bit image, the packages the build needs, the login service and how to reach the
instance from another computer. Start with a hosted model. A model served on the Jetson's GPU is a
separate setup, and LoopClaw does not check that it fits in the board's memory.

## What has been checked

The commands below have not yet been run on Jetson hardware. The same install, onboarding and
first reply are checked in a clean x86_64 container by `tests/container/install.container.test.ts`.
With `LOOPCLAW_CONTAINER_PLATFORM=linux/arm64` that check runs in `ubuntu:22.04` on arm64, the base
of JetPack 6, once the host can run arm64 images; it has not been run there yet. The board
diagnostics at the end are NVIDIA's tools, listed so you know where to look.

## Prepare the board

1. Flash a JetPack release that supports your module and carrier board, with NVIDIA's SDK Manager
   or the instructions for your board. LoopClaw does not depend on a particular JetPack version.
2. Check that the image is 64-bit:

   ```bash
   uname -m    # aarch64
   ```

3. Install the tools the build uses. `python3`, `make` and `g++` compile the terminal addon
   (`node-pty`), which has no prebuilt binary for Linux; without them the terminal tools are left
   out and everything else works.

   ```bash
   sudo apt-get update
   sudo apt-get install -y git curl ca-certificates python3 make g++
   ```

4. Use an SSD if the board takes one, and a power supply and cooling rated for a machine that stays
   on.

## Install

Run the command from the [README](../../README.md#install) as your own user, not as root:

```bash
git clone https://github.com/getloopscale/loopzero.git loopzero && loopzero/apps/loopclaw/install.sh
```

JetPack's own Node is too old for LoopClaw. When `node` is missing or older than 22.16.0, the
script downloads the Node release pinned in `apps/loopclaw/node-release.sha256` from nodejs.org,
compares the tarball with its pinned SHA-256 before unpacking it, and installs it under
`~/.local/share/loopclaw/node`. Nothing is installed when the digest differs. The launcher it writes
in `~/.local/bin/loopclaw` names that Node, so it does not need to be on your `PATH`. Set
`LOOPCLAW_INSTALL_NODE=no` to have the script stop instead and install Node yourself.

## Configure and run as a service

On a board with no screen, onboard with flags and install the login service in the same command.
The model key is read from the variable you name, never from the command line:

```bash
export OPENROUTER_API_KEY=...    # in your shell only; onboarding copies it into the 0600 file
loopclaw onboard --yes --model openrouter/google/gemini-2.5-flash-lite \
  --api-key-env OPENROUTER_API_KEY --port 8787 --owners telegram:<your id> --install-daemon
```

`--install-daemon` runs `loopclaw daemon install` once the configuration is written: a
`systemd --user` unit that starts now and at login. A systemd user unit stops when you log out
unless lingering is on for your user. Turn it on, and check it:

```bash
loginctl enable-linger "$USER"
loginctl show-user "$USER" -p Linger    # Linger=yes
```

Then check the instance:

```bash
loopclaw daemon status    # exit 0 while the service runs
loopclaw health           # asks the instance's /health
loopclaw logs --follow
```

## Reach it from your computer

LoopClaw binds `127.0.0.1` by default. Keep it that way and tunnel the port over SSH from your own
computer:

```bash
ssh -N -L 8787:127.0.0.1:8787 <user>@<jetson address>
```

Then open `http://127.0.0.1:8787/webchat` there. WebChat needs a token: add
`LOOPCLAW_WEBCHAT_TOKEN="<a long random value>"` to `~/.config/loopclaw/loopclaw.env` and run
`loopclaw daemon restart` first. The chat platforms you configured connect out from the board and
need no open port.

## Sandbox on arm64

With `LOOPCLAW_SANDBOX=workspace-write`, the commands the agent runs go through a bubblewrap
sandbox (see the README's sandbox section). Install it with `sudo apt-get install -y bubblewrap`.
On arm64 the syscall filter that sits on top of bubblewrap comes with the loopzero-sdk release
after 0.1.2. With 0.1.2, the version LoopClaw installs today,
the sandbox runs without that filter on arm64 and prints a warning saying so; the filesystem and
network confinement still apply.

## Board diagnostics

These tools come with JetPack images that include NVIDIA's utilities:

```bash
sudo nvpmodel -q    # the current power mode
tegrastats          # memory, CPU and GPU load and temperatures; Ctrl+C stops it
free -h             # memory and swap
swapon --show       # which swap is active, zram included
```

Power modes and their limits differ between modules. Read the Jetson Linux developer guide for
your JetPack release before changing one. If the instance is killed for lack of memory, `free -h`
and `journalctl --user -u loopclaw` show it; zram swap takes its space from the same RAM.

## Next

- [Run an agent's turns on a paired worker](../../README.md#run-an-agents-turns-on-a-paired-worker),
  for example with a model served on the board itself.
- [Backups](../../README.md#usage-telemetry-and-backups) of the configuration, state and workspace.
- `loopclaw update` to move to a newer build; it restarts the service.
