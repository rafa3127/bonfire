# The world-save / archive bucket — hibernate writes here, wake reads from here. Static platform: it
# exists whether or not any server is lit, so it is Terraform's, not the adapter's (ownership boundary,
# ADR 0013 D2).
#
# In the original deployment this bucket predates Terraform (created by hand in Milestone 3) and was
# adopted with `terraform import`; a fresh deployment simply creates it. force_destroy stays false so a
# stray `destroy` can never wipe saved worlds.

resource "google_storage_bucket" "saves" {
  name     = var.save_bucket_name
  location = var.region

  storage_class               = var.save_bucket_storage_class
  uniform_bucket_level_access = true
  force_destroy               = false

  depends_on = [google_project_service.enabled]
}

# The heartbeat store (ADR 0013 D5) — DELIBERATELY a separate bucket from the saves. The in-VM agent
# must WRITE here each poll, which means granting the VM service account object write (iam.tf). Keeping
# heartbeats out of the save bucket means that write grant can never reach a durable world archive: the
# worst a compromised VM can do is scribble on throwaway status blobs.
#
# Heartbeats are transient (overwritten every poll); a 1-day age rule auto-reaps orphans left by a
# destroyed server. force_destroy is true precisely because nothing here is precious.

resource "google_storage_bucket" "heartbeats" {
  name     = var.heartbeat_bucket_name
  location = var.region

  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  force_destroy               = true

  lifecycle_rule {
    condition {
      age = 1 # days; a heartbeat older than this is stale by definition
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.enabled]
}
