# LoopClaw on a Boat VM

[Boat](https://boat.dev) rents Ubuntu virtual machines, called sandboxes, with SSH and Docker,
billed per second. A sandbox stops after one hour unless you say otherwise, and keeping one running
needs a paid plan. Boat handles the VM: creating it, billing, stopping and resuming it. LoopClaw runs
inside it like on any Linux server and does not use Boat's own agents or models.

There are two ways to use a sandbox:

- **As the host.** LoopClaw, its configuration, its channels and its workspace live on the VM.
- **As a worker.** LoopClaw runs somewhere else and sends one agent's turns to a LoopClaw worker on
  the VM.

## What has been checked

The commands on this page have not yet been run on a Boat sandbox. The LoopClaw install, onboarding
and first reply passed on 2026-12-07 in clean arm64 containers (`tests/container/registry-install.container.test.ts`),
and on x86_64 the checkout install is checked by `tests/container/install.container.test.ts`. The
`boat` commands come from Boat's documentation; check them against `boat --help` for your version.

## Host LoopClaw on Boat

### Create the sandbox

Install the Boat CLI with its [quickstart](https://docs.boat.dev/quickstart), then create a sandbox
from your own computer:

```bash
boat new --type default --no-env --no-auto-stop
```

- `--no-env` leaves your Boat account's environments and credentials out of the VM. LoopClaw gets
  its own keys during onboarding.
- `--no-auto-stop` keeps the VM running, and billed, until you stop it. The free trial refuses it.
  For a short test, leave it out and read the stop deadline with `boat info <id>`. LoopClaw's
  activity does not push that deadline back.

Note the sandbox id the command prints (`bx_...`) and use it below in place of `<id>`.

### Install and start

```bash
boat ssh <id>
```

In the VM, check the architecture and install what npm needs to compile the terminal addon:

```bash
uname -m    # x86_64 or aarch64
sudo apt-get update
sudo apt-get install -y curl ca-certificates python3 make g++
```

Then install the published package as your own user. The sandbox's Node is used when it is 22.18.0
or newer (24.11.0 or newer on Node 24); otherwise install the pinned release first, as the [Jetson guide](jetson.md#install)
shows (pick the `linux-x64` line of `node-release.sha256` on x86_64).

```bash
npm config set prefix "$HOME/.npm-global"
export PATH="$HOME/.npm-global/bin:$PATH"
npm install -g loopclaw
export OPENROUTER_API_KEY=...
loopclaw onboard --yes --model openrouter/google/gemini-2.5-flash-lite \
  --api-key-env OPENROUTER_API_KEY --port 8787 --owners telegram:<your id> --install-daemon
loginctl enable-linger "$USER"
loopclaw daemon status
```

If the SSH session has no systemd user manager and `--install-daemon` fails, run `loopclaw start`
in the foreground to try it out. A foreground process ends with the session and does not come
back after a stop and resume.

### Open the chat privately

LoopClaw binds `127.0.0.1` on the VM. Forward its port from a second terminal on your computer and
keep the forward running:

```bash
boat forward <id> --remote 8787 --local 8787
```

WebChat needs a token: add `LOOPCLAW_WEBCHAT_TOKEN="<a long random value>"` to
`~/.config/loopclaw/loopclaw.env` on the VM and run `loopclaw daemon restart`. Then open
`http://127.0.0.1:8787/webchat` and enter the token. The forward needs no public URL and no change
to `LOOPCLAW_HOST`. Treat the WebChat and control tokens in `~/.config/loopclaw/loopclaw.env`, and
any Boat access URL, as secrets.

### Stop, resume and back up

From your computer:

```bash
boat stop <id>
boat resume <id>
boat info <id>
```

A stop ends every process; Boat restores the disk on resume. With lingering on, the user service
starts again with the VM. After a resume, check `loopclaw daemon status` and start the port forward
again; Boat may give the VM a new address, and `boat ssh` follows it.

A stopped sandbox's disk is kept for a limited time ([Boat snapshots](https://docs.boat.dev/snapshots)).
Copy LoopClaw's state out of the VM before relying on it for long or deleting the sandbox; see
[backups](../../README.md#usage-telemetry-and-backups).

## Use a Boat VM as a worker

A worker runs whole turns of one agent on its own model, and the answers go back to the chat on the
main instance. The commands are in the README section
[Run an agent's turns on a paired worker](../../README.md#run-an-agents-turns-on-a-paired-worker).
For a Boat VM:

1. Install LoopClaw on the VM as above, without `--install-daemon`.
2. Pair it with the main instance and run `loopclaw worker serve` there. The worker dials the main
   instance, so the VM must reach its control address: a public HTTPS address, or a tunnel you set
   up yourself.

LoopClaw does not yet create, start or delete sandboxes for you: the worker VM is one you created
and keep running.

## Boat references

- [Quickstart](https://docs.boat.dev/quickstart)
- [SSH and port forwarding](https://docs.boat.dev/ssh-access)
- [Auto-stop](https://docs.boat.dev/long-running-tasks/auto-stop)
- [Snapshots](https://docs.boat.dev/snapshots)
