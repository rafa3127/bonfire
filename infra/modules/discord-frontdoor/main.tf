# The Discord front door (ADR 0014) — the external, always-available control plane: a Cloud Run
# webhook service Discord posts interactions to. Static platform (ownership boundary, ADR 0013 D2).
# One module instance = one Discord application = one game server; this is the boundary where an
# alternative front door (e.g. Telegram) would plug in without the platform noticing (ADR 0015 D1).
#
# The auth model INVERTS the watchdog's (ADR 0014 D2): Discord cannot present OIDC, so run.invoker is
# open to allUsers and the app verifies every request's Ed25519 signature against the application
# public key. There is no invoker SA at the IAM layer — the signature IS the authentication. The one
# other caller is the service itself (ADR 0018 D2): POST /work carries an OIDC id-token minted by the
# runtime SA below, verified in-app (audience = SELF_URL, email = WORK_INVOKER_SA).

# Cloud Run's deterministic URL (https://<service>-<project-number>.<region>.run.app) needs the
# project number. SELF_URL is computed this way — instead of reading the service's own status URL —
# because an env var cannot reference the resource it is declared on (a self-reference cycle).
data "google_project" "this" {
  project_id = var.project_id
}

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

    # Interactions are answered in <3s (the DEFERRED ack); the minutes-long work — an ignition, a
    # wake's ssh import, a cold hibernate — arrives as its OWN self-addressed request (POST /work,
    # ADR 0018 D2), so the timeout must cover the longest use-case, not the ack. Concurrency stays
    # at the platform default (80): the ack and the work request it fires must coexist on the single
    # instance.
    timeout = "3600s"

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
      env {
        # The service's own public URL (ADR 0018 D2): the target of the self-addressed work POST and
        # the audience of its OIDC token. Deterministic-URL form (see data.google_project above).
        name  = "SELF_URL"
        value = "https://${var.service_name}-${data.google_project.this.number}.${var.region}.run.app"
      }
      env {
        # /work only accepts OIDC id-tokens minted by this SA — i.e. by the service itself.
        name  = "WORK_INVOKER_SA"
        value = google_service_account.discord.email
      }
      env {
        # The game's public join port. Flows into the agent env-file (ADR 0018 D1): the in-VM agent
        # announces "ready — join at <external IP>:<this>" on its first LIT.
        name  = "GAME_PORT"
        value = tostring(var.game_port)
      }

      # --- Second game: Astroneer (ADR 0019 D1). The whole ASTRONEER_* group exists only when
      # astroneer_channel_id is set (the activation switch — see the precondition below); the app's
      # env schema mirrors the same all-or-none. Every block gates on the switch so a single-game
      # deployment's service env is byte-identical to before.
      dynamic "env" {
        for_each = var.astroneer_channel_id == null ? [] : [var.astroneer_channel_id]
        content {
          name  = "ASTRONEER_CHANNEL_ID"
          value = env.value
        }
      }
      dynamic "env" {
        # Doubly gated: its game's announcement webhook is optional even when the game is wired.
        for_each = var.astroneer_channel_id == null || var.astroneer_channel_webhook_url == null ? [] : [var.astroneer_channel_webhook_url]
        content {
          name  = "ASTRONEER_CHANNEL_WEBHOOK_URL"
          value = env.value
        }
      }
      dynamic "env" {
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_SERVER_PASSWORD"
          value = var.astroneer_server_password
        }
      }
      dynamic "env" {
        # Must match the ConsolePassword persisted in the pre-seeded archive's INI (ADR 0019 D2).
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_CONSOLE_PASSWORD"
          value = var.astroneer_console_password
        }
      }
      dynamic "env" {
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_OWNER_NAME"
          value = var.astroneer_owner_name
        }
      }
      dynamic "env" {
        # Each game ships its own agent image (ADR 0019 D3): apps/astroneer-gce-agent.
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_AGENT_IMAGE"
          value = var.astroneer_agent_image
        }
      }
      dynamic "env" {
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_IMAGE"
          value = var.astroneer_image
        }
      }
      dynamic "env" {
        # Must be included in the platform's game_udp_ports (the console TCP port never is — ADR 0019 D3).
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_GAME_PORT"
          value = tostring(var.astroneer_game_port)
        }
      }
      dynamic "env" {
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_EMBER_GRACE_MS"
          value = tostring(var.astroneer_ember_grace_ms)
        }
      }
      dynamic "env" {
        for_each = var.astroneer_channel_id == null ? [] : [1]
        content {
          name  = "ASTRONEER_SERVER_NAME"
          value = var.astroneer_server_name
        }
      }
      dynamic "env" {
        for_each = var.astroneer_channel_id == null || var.astroneer_instance_name == null ? [] : [var.astroneer_instance_name]
        content {
          name  = "ASTRONEER_INSTANCE_NAME"
          value = env.value
        }
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi" # wake/hibernate STREAM the tar; nothing buffers a world in memory
        }
        # ADR 0018 D3: request-shaped billing. Nothing runs post-response anymore — readiness is
        # announced by the in-VM agent (D1) and the deferred use-case work arrives as its own /work
        # request (D2) — so the CPU is billed for the milliseconds of the ack plus the actual minutes
        # of work, instead of a fully-billed warm instance through every ~15-min idle tail.
        cpu_idle = true
        # Discord's 3s interaction deadline still races the cold start (scale-to-zero holds the POST
        # while the container boots). Lazy SDK composition (ADR 0016 D3) keeps the ack path light and
        # the boost accelerates what boot remains; both survive the ADR 0018 flip unchanged.
        startup_cpu_boost = true
      }
    }
  }

  # Same API normalization noise as the watchdog service: ignore the backfilled service-level scaling.
  lifecycle {
    ignore_changes = [scaling]

    # The second game's all-or-none, enforced at plan time (the app's env schema enforces the same
    # rule at boot — this just fails earlier, before a broken revision ships).
    precondition {
      condition = var.astroneer_channel_id == null || (
        var.astroneer_server_password != null &&
        var.astroneer_console_password != null &&
        var.astroneer_owner_name != null &&
        var.astroneer_agent_image != null
      )
      error_message = "astroneer_channel_id is set, so astroneer_server_password, astroneer_console_password, astroneer_owner_name and astroneer_agent_image are required (ADR 0019 D1)."
    }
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
