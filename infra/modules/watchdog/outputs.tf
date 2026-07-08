output "watchdog_url" {
  description = "Base URL of the watchdog Cloud Run service (the Scheduler POSTs <url>/sweep)."
  value       = google_cloud_run_v2_service.watchdog.uri
}

output "watchdog_service_account_email" {
  description = "Email of the watchdog's runtime service account (the sweep actor)."
  value       = google_service_account.watchdog.email
}
