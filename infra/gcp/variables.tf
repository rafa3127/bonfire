# Inputs. Environment-specific values (the GCP project, the globally-unique bucket name) have no default
# and are supplied via a gitignored terraform.tfvars — the committed repo stays generic (potentially OSS).
# Generic platform conventions (game port, network, tags, SA id) carry sensible defaults that match what
# the `compute-gce` adapter already hardcodes, so infra and code never drift.

variable "project_id" {
  description = "The GCP project that IS the Bonfire platform (one project = the platform, ADR 0008 D1)."
  type        = string
}

variable "region" {
  description = "Default region for regional resources (the save bucket)."
  type        = string
  default     = "us-east1"
}

variable "save_bucket_name" {
  description = "Globally-unique name of the world-save / archive bucket (hibernate/wake target)."
  type        = string
}

variable "heartbeat_bucket_name" {
  description = "Globally-unique name of the heartbeat bucket (ADR 0013 D5); separate from saves so the VM's write grant never touches a durable world archive."
  type        = string
}

variable "save_bucket_storage_class" {
  description = "Storage class for the save bucket."
  type        = string
  default     = "STANDARD"
}

variable "network" {
  description = "VPC network the game VMs attach to. The adapter provisions on the default network."
  type        = string
  default     = "default"
}

variable "game_network_tag" {
  description = "Network tag the firewall rule targets — must equal the adapter's DEFAULT_NETWORK_TAG."
  type        = string
  default     = "bonfire-game"
}

variable "game_udp_port" {
  description = "The game's UDP port opened to players. REST (8212) and RCON (25575) stay closed (ADR 0011 D3)."
  type        = number
  default     = 8211
}

variable "vm_service_account_id" {
  description = "Account id (local part) of the least-privilege service account the game VMs run as."
  type        = string
  default     = "bonfire-vm"
}

# --- Watchdog (increment 2, ADR 0013 D3/D4) ---

variable "game_zone" {
  description = "Zone the platform provisions game VMs into. The watchdog sweeps exactly this zone (GCP_ZONE); must match what palworld-gce uses."
  type        = string
  default     = "us-central1-a"
}

variable "watchdog_image" {
  description = "Container image for the watchdog Cloud Run service (apps/bonfire-watchdog), e.g. <region>-docker.pkg.dev/<project>/<repo>/watchdog:<tag>. Push it before apply."
  type        = string
}

variable "watchdog_service_account_id" {
  description = "Account id (local part) of the watchdog's runtime service account; '-invoker' is appended for the Scheduler's OIDC identity."
  type        = string
  default     = "bonfire-watchdog"
}

variable "sweep_schedule" {
  description = "Cron cadence of the watchdog sweep. Low frequency by design (ADR 0013 D4): the in-VM agent is the fast plane; the sweep only catches what leaks past it."
  type        = string
  default     = "*/15 * * * *"
}

variable "hibernate_grace_ms" {
  description = "A VM stopped (auto-rested) for longer than this is cold-stored: archive + destroy, idle cost ~zero (ms)."
  type        = number
  default     = 1800000 # 30 min
}

variable "stale_heartbeat_ms" {
  description = "A RUNNING VM whose heartbeat is older than this is force-stopped — its in-VM watcher is presumed dead (ms)."
  type        = number
  default     = 600000 # 10 min
}

variable "image_repository_id" {
  description = "Artifact Registry repository id for the platform's container images."
  type        = string
  default     = "bonfire"
}

# --- Discord front door (increment 3, ADR 0014) ---

variable "discord_image" {
  description = "Container image for the Discord front-door Cloud Run service (apps/palworld-discord-gce). Push it before apply."
  type        = string
}

variable "discord_service_account_id" {
  description = "Account id (local part) of the Discord front door's runtime service account."
  type        = string
  default     = "bonfire-discord"
}

variable "discord_public_key" {
  description = "The Discord application's Ed25519 public key (hex, from the Developer Portal) — the app verifies every interaction against it."
  type        = string
}

variable "discord_app_id" {
  description = "The Discord application id (used to PATCH the deferred reply's @original)."
  type        = string
}

variable "discord_channel_webhook_url" {
  description = "Channel webhook URL for out-of-band announcements (the D6 'ready to join'). Null disables announcements."
  type        = string
  default     = null
  sensitive   = true # the token in the URL lets anyone post to the channel
}

variable "discord_channel_id" {
  description = "When set, the front door only serves interactions from this channel (single-entry channel -> server routing)."
  type        = string
  default     = null
}

variable "admin_password" {
  description = "The game server's admin password: feeds the container env at provision and the agent's REST access. Lives in TF state (access-controlled bucket); Secret Manager is the recorded follow-up."
  type        = string
  sensitive   = true
}

variable "agent_image" {
  description = "In-VM idle-watch agent image (ADR 0011). Null provisions game-only VMs (no auto-rest) — set it for the real platform."
  type        = string
  default     = null
}

variable "server_password" {
  description = "Palworld server join password. COMMUNITY=true lists the server in the public in-game browser (the only join path for Xbox/Game-Pass clients, ADR 0014-era live finding) — without a password, anyone browsing can join."
  type        = string
  default     = null
  sensitive   = true
}

variable "query_udp_port" {
  description = "The server's query port (discovery/join negotiation) — part of the public surface a community/crossplay server needs; the console join flow dies silently without it (found live)."
  type        = number
  default     = 27015
}

variable "server_name" {
  description = "In-game server name — what players search in the community browser. Change it to disambiguate from stale (zombie) listings of previous boots."
  type        = string
  default     = "Bonfire Palworld"
}
