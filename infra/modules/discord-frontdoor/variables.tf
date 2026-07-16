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
