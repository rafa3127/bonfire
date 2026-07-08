# Container images for the platform's deployables (the in-VM agent, the watchdog, the front doors).
# Static platform: the repository exists whether or not a server is lit. Terraform owns the repository
# only — images are BUILT and PUSHED by the operator (see the validation runbooks), never by Terraform.
#
# Per-deployment registry by design (ADR 0015 D5): each deployment owns its repository and pins its own
# image tags, so deployments upgrade independently and billing stays cleanly separated.

resource "google_artifact_registry_repository" "images" {
  repository_id = var.image_repository_id
  location      = var.region
  format        = "DOCKER"
  description   = "Bonfire container images (agent, watchdog)"

  depends_on = [google_project_service.enabled]
}

# The game VMs pull the agent sidecar from this repository at boot, authenticating via
# docker-credential-gcr as the VM service account (found live: an anonymous AR pull 403s). Repo-scoped
# read only — the SA's least-privilege posture (stop+get self, heartbeat write) otherwise stands.
resource "google_artifact_registry_repository_iam_member" "vm_image_reader" {
  repository = google_artifact_registry_repository.images.name
  location   = google_artifact_registry_repository.images.location
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.vm.email}"
}
