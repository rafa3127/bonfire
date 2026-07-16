# Inputs of the platform piece. Names carry today's values as defaults (ADR 0015 D4): the migrated
# deployment keeps every current name (so the `moved` blocks suffice), and a second deployment sharing
# the SAME project overrides them to coexist. A deployment in its own project (the recommended shape for
# billing separation, ADR 0015 D2) can keep every default.

variable "project_id" {
  description = "The GCP project this deployment lives in (one project = one platform instance)."
  type        = string
}

variable "region" {
  description = "Default region for regional resources (buckets, registry)."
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
  description = "Network tag the firewall rule targets — must equal the adapter's DEFAULT_NETWORK_TAG (and be distinct per deployment when two share a project: the watchdog sweeps by this tag)."
  type        = string
  default     = "bonfire-game"
}

variable "game_udp_ports" {
  description = "The games' UDP ports opened to players — the union across the deployment's games (ADR 0019 D3: e.g. [8211, 8777] for Palworld + Astroneer). REST (8212), RCON (25575) and the Astroneer TCP console stay closed (ADR 0011 D3)."
  type        = list(number)
  default     = [8211]
}

variable "query_udp_port" {
  description = "The server's query port (discovery/join negotiation) — part of the public surface a community/crossplay server needs (found live)."
  type        = number
  default     = 27015
}

variable "firewall_rule_name" {
  description = "Name of the game firewall rule."
  type        = string
  default     = "bonfire-game-udp"
}

variable "vm_service_account_id" {
  description = "Account id (local part) of the least-privilege service account the game VMs run as."
  type        = string
  default     = "bonfire-vm"
}

variable "vm_self_stop_role_id" {
  description = "Custom role id for the VM's self-stop role. GCP role ids allow [a-zA-Z0-9_.] only — no dashes."
  type        = string
  default     = "bonfireVmSelfStop"
}

variable "image_repository_id" {
  description = "Artifact Registry repository id for this deployment's container images."
  type        = string
  default     = "bonfire"
}
