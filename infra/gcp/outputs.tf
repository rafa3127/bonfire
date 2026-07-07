# Outputs other layers consume: the cloud composition roots (palworld-gce / the watchdog) read these to
# wire their env (e.g. VM_SERVICE_ACCOUNT, GCS_BUCKET) instead of hardcoding them.

output "save_bucket_name" {
  description = "Name of the world-save / archive bucket."
  value       = google_storage_bucket.saves.name
}

output "heartbeat_bucket_name" {
  description = "Name of the heartbeat bucket (HEARTBEAT_BUCKET for the agent; read by the watchdog + Discord)."
  value       = google_storage_bucket.heartbeats.name
}

output "vm_service_account_email" {
  description = "Email of the least-privilege service account the game VMs run as (VM_SERVICE_ACCOUNT)."
  value       = google_service_account.vm.email
}

output "vm_self_stop_role_id" {
  description = "Full id of the custom self-stop role, to bind on each instance at provision time."
  value       = google_project_iam_custom_role.vm_self_stop.id
}
