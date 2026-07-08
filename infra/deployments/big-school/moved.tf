# State migration bookkeeping (ADR 0015 D3): every resource of the pre-ADR-0015 single root, mapped to
# its module address. Pure renames — zero real infrastructure changes; the acceptance bar is a clean
# `terraform plan` ("No changes"). Safe to delete once no state anywhere still uses the old addresses.

# --- platform ---

moved {
  from = google_project_service.enabled
  to   = module.platform.google_project_service.enabled
}

moved {
  from = google_storage_bucket.saves
  to   = module.platform.google_storage_bucket.saves
}

moved {
  from = google_storage_bucket.heartbeats
  to   = module.platform.google_storage_bucket.heartbeats
}

moved {
  from = google_service_account.vm
  to   = module.platform.google_service_account.vm
}

moved {
  from = google_project_iam_custom_role.vm_self_stop
  to   = module.platform.google_project_iam_custom_role.vm_self_stop
}

moved {
  from = google_storage_bucket_iam_member.vm_heartbeat_writer
  to   = module.platform.google_storage_bucket_iam_member.vm_heartbeat_writer
}

moved {
  from = google_project_iam_member.vm_log_writer
  to   = module.platform.google_project_iam_member.vm_log_writer
}

moved {
  from = google_compute_firewall.game_udp
  to   = module.platform.google_compute_firewall.game_udp
}

moved {
  from = google_artifact_registry_repository.images
  to   = module.platform.google_artifact_registry_repository.images
}

moved {
  from = google_artifact_registry_repository_iam_member.vm_image_reader
  to   = module.platform.google_artifact_registry_repository_iam_member.vm_image_reader
}

# --- watchdog ---

moved {
  from = google_service_account.watchdog
  to   = module.watchdog.google_service_account.watchdog
}

moved {
  from = google_service_account.watchdog_invoker
  to   = module.watchdog.google_service_account.watchdog_invoker
}

moved {
  from = google_project_iam_member.watchdog_compute
  to   = module.watchdog.google_project_iam_member.watchdog_compute
}

moved {
  from = google_storage_bucket_iam_member.watchdog_archive_writer
  to   = module.watchdog.google_storage_bucket_iam_member.watchdog_archive_writer
}

moved {
  from = google_storage_bucket_iam_member.watchdog_heartbeat_reader
  to   = module.watchdog.google_storage_bucket_iam_member.watchdog_heartbeat_reader
}

moved {
  from = google_cloud_run_v2_service.watchdog
  to   = module.watchdog.google_cloud_run_v2_service.watchdog
}

moved {
  from = google_cloud_run_v2_service_iam_member.watchdog_invoker
  to   = module.watchdog.google_cloud_run_v2_service_iam_member.watchdog_invoker
}

moved {
  from = google_cloud_scheduler_job.watchdog_sweep
  to   = module.watchdog.google_cloud_scheduler_job.watchdog_sweep
}

# --- discord front door ---

moved {
  from = google_service_account.discord
  to   = module.discord.google_service_account.discord
}

moved {
  from = google_project_iam_member.discord_compute
  to   = module.discord.google_project_iam_member.discord_compute
}

moved {
  from = google_service_account_iam_member.discord_act_as_vm
  to   = module.discord.google_service_account_iam_member.discord_act_as_vm
}

moved {
  from = google_storage_bucket_iam_member.discord_archive_user
  to   = module.discord.google_storage_bucket_iam_member.discord_archive_user
}

moved {
  from = google_storage_bucket_iam_member.discord_heartbeat_reader
  to   = module.discord.google_storage_bucket_iam_member.discord_heartbeat_reader
}

moved {
  from = google_cloud_run_v2_service.discord
  to   = module.discord.google_cloud_run_v2_service.discord
}

moved {
  from = google_cloud_run_v2_service_iam_member.discord_public
  to   = module.discord.google_cloud_run_v2_service_iam_member.discord_public
}
