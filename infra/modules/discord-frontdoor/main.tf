# The Discord front door (ADR 0014) — the external, always-available control plane: a Cloud Run
# webhook service Discord posts interactions to. Static platform (ownership boundary, ADR 0013 D2).
# One module instance = one Discord application = one game server; this is the boundary where an
# alternative front door (e.g. Telegram) would plug in without the platform noticing (ADR 0015 D1).
#
# The auth model INVERTS the watchdog's (ADR 0014 D2): Discord cannot present OIDC, so run.invoker is
# open to allUsers and the app verifies every request's Ed25519 signature against the application
# public key. There is no invoker SA here — the signature IS the authentication.

resource "google_service_account" "discord" {
  account_id   = var.discord_service_account_id
  display_name = "Bonfire Discord front door (Cloud Run runtime: the operator's actor)"
}

# The same external-actor compute powers as the watchdog (ADR 0010 D4): kindle/wake provision VMs and
# their disks, hibernate exports via the reader worker and destroys, rest stops. See the watchdog
# module for why instanceAdmin.v1 over a hand-rolled custom role.
resource "google_project_iam_member" "discord_compute" {
  project = var.project_id
  role    = "roles/compute.instanceAdmin.v1"
  member  = "serviceAccount:${google_service_account.discord.email}"
}

# Unlike the watchdog, this host PROVISIONS game VMs that run as the least-privilege VM SA (ADR 0011
# D2) — and creating an instance with an attached SA requires actAs on that SA.
resource "google_service_account_iam_member" "discord_act_as_vm" {
  service_account_id = var.vm_service_account_name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.discord.email}"
}

# wake READS world archives, cold hibernate WRITES them (overwrite = create + delete) -> objectUser.
resource "google_storage_bucket_iam_member" "discord_archive_user" {
  bucket = var.save_bucket_name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:${google_service_account.discord.email}"
}

# /status and /who read the agent-published heartbeat (ADR 0012 D5.1) — read-only.
resource "google_storage_bucket_iam_member" "discord_heartbeat_reader" {
  bucket = var.heartbeat_bucket_name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.discord.email}"
}

resource "google_cloud_run_v2_service" "discord" {
  name     = var.service_name
  location = var.region

  # Disposable: recreating the service costs nothing (worlds live in GCS, config lives here).
  deletion_protection = false

  ingress = "INGRESS_TRAFFIC_ALL" # Discord posts from the public internet; auth is the Ed25519 check

  template {
    service_account = google_service_account.discord.email

    scaling {
      max_instance_count = 1 # one game, one operator surface; no fan-out to coordinate
    }

    # Interactions are answered in <3s (the DEFERRED ack). The minutes-long work — an ignition, a
    # cold hibernate — rides the instance AFTER the response, which is why cpu_idle=false below
    # (instance-based billing, ADR 0014 D3): the CPU stays allocated between requests.
    timeout = "60s"

    containers {
      image = var.discord_image

      env {
        name  = "DISCORD_PUBLIC_KEY"
        value = var.discord_public_key
      }
      env {
        name  = "DISCORD_APP_ID"
        value = var.discord_app_id
      }
      dynamic "env" {
        for_each = var.discord_channel_webhook_url == null ? [] : [var.discord_channel_webhook_url]
        content {
          name  = "DISCORD_CHANNEL_WEBHOOK_URL"
          value = env.value
        }
      }
      dynamic "env" {
        for_each = var.discord_channel_id == null ? [] : [var.discord_channel_id]
        content {
          name  = "DISCORD_CHANNEL_ID"
          value = env.value
        }
      }
      env {
        name  = "SERVER_NAME"
        value = var.server_name
      }
      env {
        name  = "ADMIN_PASSWORD"
        value = var.admin_password
      }
      dynamic "env" {
        for_each = var.server_password == null ? [] : [var.server_password]
        content {
          name  = "SERVER_PASSWORD"
          value = env.value
        }
      }
      dynamic "env" {
        for_each = var.instance_name == null ? [] : [var.instance_name]
        content {
          name  = "INSTANCE_NAME"
          value = env.value
        }
      }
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
        name  = "VM_SERVICE_ACCOUNT"
        value = var.vm_service_account_email
      }
      env {
        # provision binds this role on each fresh instance (instance IAM dies with the instance —
        # the manual runbook step silently regressed on every destroy+kindle until this).
        name  = "VM_SELF_STOP_ROLE"
        value = var.vm_self_stop_role_id
      }
      dynamic "env" {
        for_each = var.agent_image == null ? [] : [var.agent_image]
        content {
          name  = "AGENT_IMAGE"
          value = env.value
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi" # wake/hibernate STREAM the tar; nothing buffers a world in memory
        }
        cpu_idle = false # ADR 0014 D3: keep the CPU after the ack so the deferred work is not throttled
        # Discord's 3s interaction deadline races the cold start (scale-to-zero holds the POST while
        # the container boots — the SDK import chain alone eats ~3s at 1 vCPU, so the first command
        # after idle dies as "did not respond" and only warms the instance). Boosted CPU during
        # startup roughly halves the boot; the full fix (lazy-loading the SDKs so listen precedes
        # them) is a recorded follow-up.
        startup_cpu_boost = true
      }
    }
  }

  # Same API normalization noise as the watchdog service: ignore the backfilled service-level scaling.
  lifecycle {
    ignore_changes = [scaling]
  }
}

# Public at the IAM layer, by necessity (ADR 0014 D2): Discord is the caller and cannot authenticate
# to GCP. Every request is Ed25519-verified in the app before any parsing.
resource "google_cloud_run_v2_service_iam_member" "discord_public" {
  name     = google_cloud_run_v2_service.discord.name
  location = google_cloud_run_v2_service.discord.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
