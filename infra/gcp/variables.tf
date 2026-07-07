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
