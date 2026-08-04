# Architecture Decision Records (ADRs)

Non-trivial architecture decisions are recorded here, one file per decision, numbered in order.
Each ADR captures the **context**, the **decision**, the **alternatives considered**, and the
**consequences** — the *why*, not just the *what*.

When a decision is superseded, add a new ADR and set the old one's `status` to `superseded`
(link to the replacement). Do not rewrite history.

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-naming-and-domain-language.md) | Naming and domain language (Bonfire, `kindle`/`rest`, states) | accepted |
| [0002](0002-hexagonal-architecture.md) | Hexagonal architecture (functional core, imperative shell) | accepted |
| [0003](0003-tech-stack.md) | Tech stack | accepted |
| [0004](0004-command-execution-in-core.md) | Command execution in a core use-case (refines 0002) | accepted |
| [0005](0005-failure-handling.md) | Failure handling: unreachable grace in domain, port-failure resilience in shell (refines 0004) | accepted |
| [0006](0006-decoupled-persistence-archive-port.md) | Decoupled state persistence: ArchivePort + hibernate/wake use-cases (refines 0002) | accepted |
| [0007](0007-cloud-topology-and-lifecycle-control-surface.md) | Cloud topology and the lifecycle control surface (refines 0002, 0006) | accepted |
| [0008](0008-cloud-runtime-topology-and-control-plane.md) | Cloud runtime topology and the two-plane control plane (refines 0006, 0007) | accepted |
| [0009](0009-gce-state-export-via-ephemeral-reader.md) | GCE state export/import via an ephemeral reader VM (refines 0006, 0008) | accepted |
| [0010](0010-control-plane-realization.md) | Control-plane realization: in-VM auto-rest, external hibernate (refines 0008, 0009) | accepted |
| [0011](0011-in-vm-agent-deployment-iam-firewall.md) | In-VM agent deployment (sidecar), IAM (stop+get on self), firewall (refines 0008, 0010) | accepted |
| [0012](0012-communication-control-plane-topology.md) | Communication control-plane topology: two-tier Discord, request/response front door, decoupled outbound (refines 0008, 0010, 0011) | accepted |
| [0013](0013-reproducible-infra-and-idle-leak-watchdog.md) | Reproducible infrastructure (Terraform) and the idle/leak watchdog (refines 0008, 0010, 0011, 0012) | accepted |
| [0014](0014-discord-front-door-on-cloud-run.md) | Discord front door's cloud host: Cloud Run + Ed25519 in-app auth + cold hibernate from the cloud (refines 0011, 0012, 0013) | accepted |
| [0015](0015-deployment-composition-roots.md) | Deployments as Terraform composition roots: reusable modules, one state per deployment (refines 0013) | accepted |
| [0016](0016-front-door-in-flight-visibility.md) | Front-door in-flight operation visibility (operations gate) + ack-before-SDKs cold start (refines 0012, 0014) | accepted |
| [0017](0017-second-game-astroneer.md) | The second game is Astroneer: TCP-console GameServerPort adapter, connect-per-command (refines 0002) | accepted |
| [0018](0018-request-shaped-front-door-billing.md) | Request-shaped front door: ready announced from the VM, deferred work as a self-addressed request, cpu_idle=true (refines 0012, 0014, 0016) | accepted |
| [0019](0019-multi-game-front-door.md) | Multi-game front door: channel→wiring map, per-game gates, second game onboarded via pre-seeded archive (refines 0012, 0015, 0017) | accepted |
| [0020](0020-idempotent-adoptive-provision.md) | `ComputePort.provision` is idempotent: it adopts an existing resource (refines 0002, 0006) | accepted |
| [0021](0021-cross-adapter-archive-layout.md) | Canonical archive layout: GceCompute un-nests a wrapper directory on import (refines 0006, 0009, 0019) | accepted |
