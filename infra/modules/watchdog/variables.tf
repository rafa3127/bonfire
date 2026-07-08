variable "project_id" {
  description = "The GCP project this deployment lives in."
  type        = string
}

variable "region" {
  description = "Region for the Cloud Run service and the Scheduler job."
  type        = string
  default     = "us-east1"
}

variable "game_zone" {
  description = "Zone the deployment provisions game VMs into. The watchdog sweeps exactly this zone (GCP_ZONE); must match what the front door uses."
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

variable "service_name" {
  description = "Name of the watchdog Cloud Run service."
  type        = string
  default     = "bonfire-watchdog"
}

variable "scheduler_job_name" {
  description = "Name of the Cloud Scheduler job that triggers the sweep."
  type        = string
  default     = "bonfire-watchdog-sweep"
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

variable "game_network_tag" {
  description = "Network tag the sweep filters instances by (NETWORK_TAG); must match the platform's."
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
