# Container images for the platform's deployables (the in-VM agent, the watchdog). Static platform:
# the repository exists whether or not a server is lit. Terraform owns the repository only — images are
# BUILT and PUSHED by the operator (see the validation runbooks), never by Terraform.

resource "google_artifact_registry_repository" "images" {
  repository_id = var.image_repository_id
  location      = var.region
  format        = "DOCKER"
  description   = "Bonfire container images (agent, watchdog)"

  depends_on = [google_project_service.enabled]
}
