# Enabled APIs — the platform's service surface. Codifies the enablement that the Milestone 3 runbook
# did by hand, plus the services Milestone 5's watchdog needs (Cloud Run, Cloud Scheduler) and the agent
# image pipeline (Artifact Registry, Cloud Build).
#
# disable_on_destroy = false: tearing down this config must never disable a project-wide API that other
# resources (or a running server) still depend on.

locals {
  enabled_apis = [
    "compute.googleapis.com",          # GceCompute: VMs, disks, firewall
    "storage.googleapis.com",          # GcsArchive + the heartbeat (ADR 0013 D5)
    "iam.googleapis.com",              # service accounts + custom roles
    "run.googleapis.com",              # the watchdog host (ADR 0013 D3)
    "cloudscheduler.googleapis.com",   # the watchdog trigger (ADR 0013 D3)
    "artifactregistry.googleapis.com", # agent + watchdog container images
    "cloudbuild.googleapis.com",       # building those images
  ]
}

resource "google_project_service" "enabled" {
  for_each = toset(local.enabled_apis)

  service            = each.value
  disable_on_destroy = false
}
