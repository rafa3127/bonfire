# Inputs of THIS deployment. Environment-specific values (the GCP project, the globally-unique bucket
# names, the Discord application) have no default and are supplied via a gitignored terraform.tfvars —
# the committed repo stays generic (ADR 0015 D6). Generic platform conventions carry defaults inside
# the modules; this root only surfaces what an operator actually tunes per deployment.

variable "project_id" {
  description = "The GCP project that IS this platform instance (one project = one deployment, ADR 0015 D2)."
  type        = string
}

variable "region" {
  description = "Default region for regional resources."
  type        = string
  default     = "us-east1"
}

variable "save_bucket_name" {
  description = "Globally-unique name of the world-save / archive bucket."
  type        = string
}

variable "heartbeat_bucket_name" {
  description = "Globally-unique name of the heartbeat bucket."
  type        = string
}

variable "network" {
  description = "VPC network the game VMs attach to."
  type        = string
  default     = "default"
}

variable "game_network_tag" {
  description = "Network tag shared by the firewall, the provisioned VMs and the watchdog's sweep filter."
  type        = string
  default     = "bonfire-game"
}

variable "game_udp_ports" {
  description = "The games' UDP ports opened to players — the union across this deployment's games (ADR 0019 D3: [8211, 8777] with Astroneer active)."
  type        = list(number)
  default     = [8211]
}

variable "query_udp_port" {
  description = "The server's query port (discovery/join negotiation)."
  type        = number
  default     = 27015
}

variable "game_zone" {
  description = "Zone this deployment provisions game VMs into; the watchdog sweeps exactly this zone."
  type        = string
  default     = "us-central1-a"
}

variable "watchdog_image" {
  description = "Container image for the watchdog Cloud Run service. Push it before apply."
  type        = string
}

variable "sweep_schedule" {
  description = "Cron cadence of the watchdog sweep."
  type        = string
  default     = "*/15 * * * *"
}

variable "hibernate_grace_ms" {
  description = "A VM stopped (auto-rested) for longer than this is cold-stored (ms)."
  type        = number
  default     = 1800000 # 30 min
}

variable "stale_heartbeat_ms" {
  description = "A RUNNING VM whose heartbeat is older than this is force-stopped (ms)."
  type        = number
  default     = 600000 # 10 min
}

variable "discord_image" {
  description = "Container image for the Discord front-door Cloud Run service. Push it before apply."
  type        = string
}

variable "discord_public_key" {
  description = "The Discord application's Ed25519 public key (hex, from the Developer Portal)."
  type        = string
}

variable "discord_app_id" {
  description = "The Discord application id."
  type        = string
}

variable "discord_channel_webhook_url" {
  description = "Channel webhook URL for out-of-band announcements. Null disables announcements."
  type        = string
  default     = null
  sensitive   = true
}

variable "discord_channel_id" {
  description = "When set, the front door only serves interactions from this channel."
  type        = string
  default     = null
}

variable "admin_password" {
  description = "The game server's admin password. Lives in TF state (access-controlled bucket); Secret Manager is the recorded follow-up."
  type        = string
  sensitive   = true
}

variable "server_password" {
  description = "Palworld server join password — the community listing is public without one."
  type        = string
  default     = null
  sensitive   = true
}

variable "server_name" {
  description = "In-game server name — what players search in the community browser."
  type        = string
  default     = "Bonfire Palworld"
}

variable "instance_name" {
  description = "GCE VM name + archive id + heartbeat key. Null uses the app default ('palworld'); MUST differ when two deployments share a project."
  type        = string
  default     = null
}

# --- Same-project coexistence overrides (ADR 0015 D4) ---
# Defaults are the original live names; a deployment sharing a project with another MUST override all
# of them (see infra/README.md). Own-project deployments leave them alone.

variable "vm_service_account_id" {
  description = "Account id (local part) of the game-VM service account."
  type        = string
  default     = "bonfire-vm"
}

variable "vm_self_stop_role_id" {
  description = "Custom role id for the VM self-stop role ([a-zA-Z0-9_.] only — no dashes)."
  type        = string
  default     = "bonfireVmSelfStop"
}

variable "firewall_rule_name" {
  description = "Name of the game firewall rule."
  type        = string
  default     = "bonfire-game-udp"
}

variable "image_repository_id" {
  description = "Artifact Registry repository id for this deployment's images."
  type        = string
  default     = "bonfire"
}

variable "watchdog_service_account_id" {
  description = "Account id (local part) of the watchdog runtime SA; '-invoker' is appended for the Scheduler identity."
  type        = string
  default     = "bonfire-watchdog"
}

variable "watchdog_service_name" {
  description = "Name of the watchdog Cloud Run service."
  type        = string
  default     = "bonfire-watchdog"
}

variable "scheduler_job_name" {
  description = "Name of the Cloud Scheduler job that triggers the sweep."
  type        = string
  default     = "bonfire-watchdog-sweep"
}

variable "discord_service_account_id" {
  description = "Account id (local part) of the Discord front door's runtime SA."
  type        = string
  default     = "bonfire-discord"
}

variable "discord_service_name" {
  description = "Name of the Discord front-door Cloud Run service."
  type        = string
  default     = "bonfire-discord"
}

variable "agent_image" {
  description = "In-VM idle-watch agent image. Null provisions game-only VMs (no auto-rest)."
  type        = string
  default     = null
}

# --- Second game: Astroneer (ADR 0019) ---
# All null by default: the deployment stays single-game until astroneer_channel_id is set (then the
# passwords/owner/agent image become required, and game_udp_ports must include the game port). Nulls
# pass through to the module, whose defaults (image, port, grace, name) then apply. lpc does not
# activate Astroneer yet — the variables exist so flipping it on is a tfvars-only change.

variable "astroneer_channel_id" {
  description = "Discord channel that controls the Astroneer server. Null keeps Astroneer unwired."
  type        = string
  default     = null
}

variable "astroneer_channel_webhook_url" {
  description = "Channel webhook URL for Astroneer's 'ready to join' announcement. Null disables it."
  type        = string
  default     = null
  sensitive   = true
}

variable "astroneer_server_password" {
  description = "Astroneer join password (the image refuses to start without one)."
  type        = string
  default     = null
  sensitive   = true
}

variable "astroneer_console_password" {
  description = "Astroneer console password — MUST match the ConsolePassword inside the pre-seeded archive's INI (ADR 0019 D2)."
  type        = string
  default     = null
  sensitive   = true
}

variable "astroneer_owner_name" {
  description = "Steam name of the Astroneer server owner/admin."
  type        = string
  default     = null
}

variable "astroneer_agent_image" {
  description = "Astroneer in-VM idle-watch agent image (apps/astroneer-gce-agent). Push it before apply."
  type        = string
  default     = null
}

variable "astroneer_image" {
  description = "Astroneer dedicated-server image. Null uses the module default (the Milestone 6 Wine wrapper)."
  type        = string
  default     = null
}

variable "astroneer_game_port" {
  description = "Astroneer's public UDP join port. Null uses the module default (8777); must ride in game_udp_ports."
  type        = number
  default     = null
}

variable "astroneer_ember_grace_ms" {
  description = "Astroneer's idle grace before auto-rest (ms). Null uses the module default (30 min)."
  type        = number
  default     = null
}

variable "astroneer_server_name" {
  description = "Astroneer in-game server name. Null uses the module default."
  type        = string
  default     = null
}

variable "astroneer_instance_name" {
  description = "Astroneer VM name + archive id + heartbeat key. Null uses the app default ('astroneer'); MUST differ when two deployments share a project."
  type        = string
  default     = null
}
