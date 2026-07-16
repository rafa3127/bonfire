# The idle/leak watchdog (ADR 0013 D3/D4) — the external sweep plane: Cloud Scheduler pings a Cloud Run
# service (apps/bonfire-watchdog) over OIDC-authenticated HTTP. All of it is static platform: these
# resources exist whether or not a server is lit (ownership boundary, ADR 0013 D2).
#
# Two identities, deliberately separate:
#   - the RUNTIME SA (what the sweep acts as) — the external actor of ADR 0010 D4: compute admin over
#     instances + archive write + heartbeat read;
#   - the INVOKER SA (who may trigger a sweep) — granted run.invoker on this one service and nothing
#     else. The app carries no token logic; this binding IS the authentication.

resource "google_service_account" "watchdog" {
  account_id   = var.watchdog_service_account_id
  display_name = "Bonfire watchdog (Cloud Run runtime: the sweep actor)"
}

resource "google_service_account" "watchdog_invoker" {
  account_id   = "${var.watchdog_service_account_id}-invoker"
  display_name = "Bonfire watchdog invoker (Cloud Scheduler OIDC identity)"
}

# The sweep's compute powers. instanceAdmin.v1 is broad with eyes open: the hibernate path needs
# create + delete (the ephemeral reader worker, then destroying the hibernated VM and its disk),
# detach/attach disk, stop (force-stop a leak), and setMetadata (`gcloud compute ssh` pushes its key
# there). Hand-enumerating a custom role for all of that buys little over the curated instanceAdmin.v1
# and rots as the adapter evolves. Project-level because the per-server instances are ephemeral —
# there is no stable resource to scope to (unlike the VM SA's per-instance stop+get, ADR 0011 D2).
resource "google_project_iam_member" "watchdog_compute" {
  project = var.project_id
  role    = "roles/compute.instanceAdmin.v1"
  member  = "serviceAccount:${google_service_account.watchdog.email}"
}

# Hibernate writes world archives; re-archiving a server OVERWRITES its object, which needs
# create + delete — hence objectUser, mirroring the heartbeat-writer rationale in the platform's iam.tf.
resource "google_storage_bucket_iam_member" "watchdog_archive_writer" {
  bucket = var.save_bucket_name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:${google_service_account.watchdog.email}"
}

# The leak signal is read-only: the watchdog never publishes a heartbeat.
resource "google_storage_bucket_iam_member" "watchdog_heartbeat_reader" {
  bucket = var.heartbeat_bucket_name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.watchdog.email}"
}

resource "google_cloud_run_v2_service" "watchdog" {
  name     = var.service_name
  location = var.region

  # Disposable: recreating the service costs nothing (worlds live in GCS, config lives here).
  deletion_protection = false

  # Network-open, IAM-closed: only OIDC-authenticated invokers holding run.invoker pass. Cloud
  # Scheduler calls in over the public path, so ingress cannot be internal-only.
  ingress = "INGRESS_TRAFFIC_ALL"

  template {
    service_account = google_service_account.watchdog.email

    # One sweep at a time: two concurrent passes could both act on the same server (a double hibernate
    # would race the reader worker). The Scheduler is the only caller and fires far apart; this cap
    # makes the serialization structural rather than assumed.
    max_instance_request_concurrency = 1
    scaling {
      max_instance_count = 1
    }

    # A hibernate pass streams a whole data disk through the reader worker — minutes, not seconds.
    timeout = "3600s" # Cloud Run's ceiling

    containers {
      image = var.watchdog_image

      env {
        name  = "GCP_PROJECT"
        value = var.project_id
      }
      env {
        name  = "GCP_ZONE"
        value = var.game_zone
      }
      env {
        name  = "GCS_BUCKET"
        value = var.save_bucket_name
      }
      env {
        name  = "HEARTBEAT_BUCKET"
        value = var.heartbeat_bucket_name
      }
      env {
        name  = "NETWORK_TAG"
        value = var.game_network_tag
      }
      env {
        name  = "HIBERNATE_GRACE_MS"
        value = tostring(var.hibernate_grace_ms)
      }
      env {
        name  = "STALE_HEARTBEAT_MS"
        value = tostring(var.stale_heartbeat_ms)
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi" # the sweep STREAMS the export tar; it never buffers a world in memory
        }
        # ADR 0018 D3 applies here too: everything the watchdog does happens inside the /sweep
        # request (timeout above covers the long hibernate pass), so nothing needs CPU between
        # requests. Left unset, the API defaults to always-allocated and the 15-min sweep cadence
        # keeps the idle instance warm ~24/7 — a fully-billed vCPU doing nothing.
        cpu_idle = true
      }
    }
  }

  # The API backfills a SERVICE-level scaling block (zeros) this config never sets; without the
  # ignore, every plan forever wants to strip it — normalization noise, not drift (found live).
  lifecycle {
    ignore_changes = [scaling]
  }
}

resource "google_cloud_run_v2_service_iam_member" "watchdog_invoker" {
  name     = google_cloud_run_v2_service.watchdog.name
  location = google_cloud_run_v2_service.watchdog.location
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.watchdog_invoker.email}"
}

resource "google_cloud_scheduler_job" "watchdog_sweep" {
  name      = var.scheduler_job_name
  region    = var.region
  schedule  = var.sweep_schedule
  time_zone = "Etc/UTC"

  # Scheduler's ceiling is 30 min — shorter than the service's 60. A hibernate-heavy sweep can outlive
  # this deadline: the Scheduler records a failed attempt while Cloud Run finishes the pass; per-server
  # actions are idempotent, so the next tick converges. Observe in the batched run before tuning.
  attempt_deadline = "1800s"

  # No retry_config: retries stay at the API default of 0 — a missed sweep is fine (the next tick
  # repeats it; retries would stack passes). Declaring `retry_count = 0` explicitly is normalized
  # away by the API and leaves a perpetual plan diff (found live in the batched run).

  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.watchdog.uri}/sweep"

    oidc_token {
      service_account_email = google_service_account.watchdog_invoker.email
      audience              = google_cloud_run_v2_service.watchdog.uri
    }
  }
}
