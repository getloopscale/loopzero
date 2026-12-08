# LoopClaw on an NVIDIA Jetson

A Jetson runs LoopClaw with the ordinary Linux install. This page lists what is specific to the
board: the 64-bit image, the packages the build needs, the login service and how to reach the
instance from another computer. Start with a hosted model. A model served on the Jetson's GPU is a
separate setup, and LoopClaw does not check that it fits in the board's memory.

## What has been checked

The install below, onboarding and a first reply from a hosted model passed on 2026-12-07 in a clean
`ubuntu:22.04` container (the base of JetPack 6) on a 2 GB arm64 machine, an AWS Graviton
t4g.small with no swap: `tests/container/registry-install.container.test.ts`. The commands have
not yet been run on Jetson hardware. The board diagnostics at the end are NVIDIA's tools, listed so
you know where to look.

## Prepare the board

1. Flash a JetPack release that supports your module and carrier board, with NVIDIA's SDK Manager
   or the instructions for your board. LoopClaw does not depend on a particular JetPack version.
2. Check that the image is 64-bit:

   ```bash
   uname -m    # aarch64
   ```

3. Install the tools npm uses. `python3`, `make` and `g++` compile the terminal addon
   (`node-pty`), which has no prebuilt binary for Linux; without them the terminal tools are left
   out and everything else works.

   ```bash
   sudo apt-get update
   sudo apt-get install -y git curl ca-certificates python3 make g++
   ```

4. Use an SSD if the board takes one, and a power supply and cooling rated for a machine that stays
   on.

## Install

JetPack's own Node is too old for LoopClaw, which needs 22.18.0 or newer. Install the release
LoopClaw pins in [`node-release.sha256`](../../node-release.sha256), checking its SHA-256 before
unpacking it (replace the version and digest with the `linux-arm64` line of that file):

```bash
cd /tmp
curl -fsSLO https://nodejs.org/dist/v22.23.5/node-v22.23.5-linux-arm64.tar.gz
echo "8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3  node-v22.23.5-linux-arm64.tar.gz" | sha256sum -c -
sudo tar -xzf node-v22.23.5-linux-arm64.tar.gz -C /usr/local --strip-components=1
```

Then install the published package as your own user, into a directory you own, so nothing runs as
root:

```bash
npm config set prefix "$HOME/.npm-global"
export PATH="$HOME/.npm-global/bin:$PATH"    # add this line to ~/.bashrc too
npm install -g loopclaw
loopclaw --version
```

The package is built JavaScript, so nothing is compiled on the board except the terminal addon. On
the 2 GB machine above the install took about 90 seconds.

Building from a checkout instead (`install.sh` in the [README](../../README.md#install)) compiles
the framework's packages on the board and needs at least 5 GiB of memory, so it refuses to start on
a 4 GB board (getloopscale/loopzero#35). Use it on a larger machine, or to work on LoopClaw itself.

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
The syscall filter that sits on top of bubblewrap covers aarch64 from loopzero-sdk 0.3.0, the
version LoopClaw 0.3.0 installs.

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
- `npm install -g loopclaw@latest`, then `loopclaw daemon restart`, to move to a newer release.
