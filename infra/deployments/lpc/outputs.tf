# Re-exported module outputs — what the operator and the runbooks consume.

output "save_bucket_name" {
  description = "Name of the world-save / archive bucket."
  value       = module.platform.save_bucket_name
}

output "heartbeat_bucket_name" {
  description = "Name of the heartbeat bucket."
  value       = module.platform.heartbeat_bucket_name
}

output "vm_service_account_email" {
  description = "Email of the least-privilege service account the game VMs run as."
  value       = module.platform.vm_service_account_email
}

output "vm_self_stop_role_id" {
  description = "Full id of the custom self-stop role, bound per-instance at provision time."
  value       = module.platform.vm_self_stop_role_id
}

output "image_repository" {
  description = "Docker path prefix of this deployment's image repository."
  value       = module.platform.image_repository
}

output "watchdog_url" {
  description = "Base URL of the watchdog Cloud Run service."
  value       = module.watchdog.watchdog_url
}

output "watchdog_service_account_email" {
  description = "Email of the watchdog's runtime service account."
  value       = module.watchdog.watchdog_service_account_email
}

output "discord_url" {
  description = "Base URL of the Discord front door; point the application's Interactions Endpoint URL at <url>/interactions."
  value       = module.discord.discord_url
}

output "discord_service_account_email" {
  description = "Email of the Discord front door's runtime service account."
  value       = module.discord.discord_service_account_email
}
