output "discord_url" {
  description = "Base URL of the Discord front door; point the application's Interactions Endpoint URL at <url>/interactions."
  value       = google_cloud_run_v2_service.discord.uri
}

output "discord_service_account_email" {
  description = "Email of the Discord front door's runtime service account."
  value       = google_service_account.discord.email
}
