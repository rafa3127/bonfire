variable "project_id" {
  description = "The GCP project this deployment lives in."
  type        = string
}

variable "region" {
  description = "Region for the Cloud Run service."
  type        = string
  default     = "us-east1"
}

variable "game_zone" {
  description = "Zone this front door provisions game VMs into (GCP_ZONE); the watchdog must sweep the same zone."
  type        = string
  default     = "us-central1-a"
}

variable "discord_image" {
  description = "Container image for the Discord front-door Cloud Run service (apps/palworld-discord-gce). Push it before apply."
  type        = string
}

variable "discord_service_account_id" {
  description = "Account id (local part) of the Discord front door's runtime service account."
  type        = string
  default     = "bonfire-discord"
}

variable "service_name" {
  description = "Name of the front-door Cloud Run service."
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
  description = "Channel webhook URL for the 'ready to join' announcement — forwarded to the in-VM agent, which posts it on its first LIT (ADR 0018 D1). Null disables announcements."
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

variable "server_password" {
  description = "Palworld server join password. COMMUNITY=true lists the server in the public in-game browser (the only join path for Xbox/Game-Pass clients) — without a password, anyone browsing can join."
  type        = string
  default     = null
  sensitive   = true
}

variable "server_name" {
  description = "In-game server name — what players search in the community browser. Change it to disambiguate from stale (zombie) listings of previous boots."
  type        = string
  default     = "Bonfire Palworld"
}

variable "instance_name" {
  description = "GCE VM name + archive id + heartbeat key for this front door's server. Null uses the app default ('palworld'); MUST be overridden when two deployments share a project."
  type        = string
  default     = null
}

variable "agent_image" {
  description = "In-VM idle-watch agent image (ADR 0011). Null provisions game-only VMs (no auto-rest) — set it for the real platform."
  type        = string
  default     = null
}

variable "game_port" {
  description = "The game's public UDP join port (GAME_PORT env). Flows through agentEnv to the in-VM agent, whose ready announcement advertises <external IP>:<this port> (ADR 0018 D1). Must match the app's spec default unless overridden there too."
  type        = number
  default     = 8211
}

variable "game_network_tag" {
  description = "Network tag stamped on provisioned VMs (NETWORK_TAG); must match the platform's firewall target."
  type        = string
  default     = "bonfire-game"
}

variable "save_bucket_name" {
  description = "The deployment's world-save bucket (from the platform module)."
  type        = string
}

variable "heartbeat_bucket_name" {
  description = "The deployment's heartbeat bucket (from the platform module)."
  type        = string
}

variable "vm_service_account_email" {
  description = "Email of the VM service account (VM_SERVICE_ACCOUNT env; from the platform module)."
  type        = string
}

variable "vm_service_account_name" {
  description = "Fully-qualified resource name of the VM service account, for the actAs binding (from the platform module)."
  type        = string
}

variable "vm_self_stop_role_id" {
  description = "Full id of the self-stop custom role, bound per-instance at provision (from the platform module)."
  type        = string
}

# --- Second game: Astroneer (ADR 0019 D1) — an optional mirrored group. astroneer_channel_id is the
# activation switch: null (the default) keeps the service single-game and none of the ASTRONEER_*
# envs exist; set it and the group's required members must come along (the app's env schema enforces
# the all-or-none at boot). Remember the platform's game_udp_ports must then include the game port.

variable "astroneer_channel_id" {
  description = "Discord channel that controls the Astroneer server. Null (default) leaves Astroneer unwired — the whole ASTRONEER_* env group only exists when this is set."
  type        = string
  default     = null
}

variable "astroneer_channel_webhook_url" {
  description = "Channel webhook URL for Astroneer's 'ready to join' announcement — forwarded to ITS in-VM agent (ADR 0018 D1). Null disables announcements for this game."
  type        = string
  default     = null
  sensitive   = true # the token in the URL lets anyone post to the channel
}

variable "astroneer_server_password" {
  description = "Astroneer join password (the image refuses to start without one). Required when astroneer_channel_id is set."
  type        = string
  default     = null
  sensitive   = true
}

variable "astroneer_console_password" {
  description = "Astroneer console password — MUST match the ConsolePassword persisted in the pre-seeded archive's INI (ADR 0019 D2: the first cloud boot is a wake and the game re-reads the archived value). Required when astroneer_channel_id is set."
  type        = string
  default     = null
  sensitive   = true
}

variable "astroneer_owner_name" {
  description = "Steam name of the Astroneer server owner/admin. Required when astroneer_channel_id is set."
  type        = string
  default     = null
}

variable "astroneer_agent_image" {
  description = "Astroneer in-VM idle-watch agent image (apps/astroneer-gce-agent — each game ships its own agent, ADR 0019 D3). Required when astroneer_channel_id is set."
  type        = string
  default     = null
}

variable "astroneer_image" {
  description = "Astroneer dedicated-server container image (the Wine wrapper proven in Milestone 6)."
  type        = string
  default     = "barumel/docker-astroneer-server:latest"
  # A passthrough deployment passes null when unset; without nullable=false that null REPLACES the
  # default (Terraform nullable semantics) and reaches the service as an empty env (live finding).
  nullable = false
}

variable "astroneer_game_port" {
  description = "Astroneer's public UDP join port. Must be included in the platform's game_udp_ports; the TCP console stays closed at the VPC layer (ADR 0019 D3)."
  type        = number
  default     = 8777
  nullable    = false # survive an explicit null from passthrough deployments (see astroneer_image)
}

variable "astroneer_ember_grace_ms" {
  description = "Astroneer's idle grace before auto-rest (ms). 30 min by default — per-game idle economics (ADR 0019 D1): Wine boots are slow, so restarts cost more than Palworld's."
  type        = number
  default     = 1800000 # 30 min
  nullable    = false   # survive an explicit null from passthrough deployments (see astroneer_image)
}

variable "astroneer_server_name" {
  description = "Astroneer in-game server name."
  type        = string
  default     = "Bonfire Astroneer"
  nullable    = false # survive an explicit null from passthrough deployments (see astroneer_image)
}

variable "astroneer_instance_name" {
  description = "GCE VM name + archive id + heartbeat key for the Astroneer server. Null uses the app default ('astroneer'); MUST be overridden when two deployments share a project."
  type        = string
  default     = null
}
