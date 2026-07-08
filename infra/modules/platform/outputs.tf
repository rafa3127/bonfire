# What the other pieces (watchdog, front doors) and the operator consume.

output "save_bucket_name" {
  description = "Name of the world-save / archive bucket."
  value       = google_storage_bucket.saves.name
}

output "heartbeat_bucket_name" {
  description = "Name of the heartbeat bucket (HEARTBEAT_BUCKET for the agent; read by the watchdog + front doors)."
  value       = google_storage_bucket.heartbeats.name
}

output "vm_service_account_email" {
  description = "Email of the least-privilege service account the game VMs run as (VM_SERVICE_ACCOUNT)."
  value       = google_service_account.vm.email
}

output "vm_service_account_name" {
  description = "Fully-qualified resource name of the VM service account (for actAs IAM bindings)."
  value       = google_service_account.vm.name
}

output "vm_self_stop_role_id" {
  description = "Full id of the custom self-stop role, to bind on each instance at provision time."
  value       = google_project_iam_custom_role.vm_self_stop.id
}

output "image_repository" {
  description = "Docker path prefix of this deployment's image repository (push agent/watchdog/front-door images here)."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}"
}
