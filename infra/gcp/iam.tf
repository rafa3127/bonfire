# Identity for the game VMs (ADR 0011 D2 / ADR 0010 D4): the VM runs as a dedicated service account whose
# ONLY power is to stop and read itself — the in-VM agent's self-rest. No start (power-on is the external
# plane), no delete, no GCS write (it never hibernates itself, ADR 0010 D2).
#
# The service account and the custom *role definition* are static platform → Terraform owns them. The
# *binding* of that role to the SA is deliberately NOT here: ADR 0011 D2 scopes it to the instance
# resource, but instances are ephemeral and adapter-owned (ownership boundary, ADR 0013 D2). So the
# binding belongs to provision time, per server — today it is the runbook's manual
# `gcloud compute instances add-iam-policy-binding` step; the clean home is `GceCompute.provision`
# applying it on the instance it just created (a tracked follow-up). Binding the role project-wide here
# would make it reproducible but widen scope past the instance-resource scoping ADR 0011 D2 chose, so we
# keep it per-instance instead.

resource "google_service_account" "vm" {
  account_id   = var.vm_service_account_id
  display_name = "Bonfire game VM (in-VM agent: self stop+get only)"

  depends_on = [google_project_service.enabled]
}

resource "google_project_iam_custom_role" "vm_self_stop" {
  role_id     = "bonfireVmSelfStop"
  title       = "Bonfire VM self-stop"
  description = "Least-privilege role for a game VM's own service account: stop + get on itself only."

  # The tightest possible set for the agent's self-rest. No compute.instances.start / .delete, no storage.*.
  permissions = [
    "compute.instances.get",
    "compute.instances.stop",
  ]
}

# Heartbeat write (ADR 0013 D5) — a deliberate, minimal widening of the stop+get-only posture (ADR 0011
# D2): the in-VM agent publishes its heartbeat each poll, so its service account needs object write. The
# grant is scoped to the THROWAWAY heartbeat bucket (storage.tf), so it can never touch a durable world
# save. objectUser (not objectCreator) because each publish OVERWRITES the same object, which needs
# create + delete. This is the one bucket-level binding that IS static (the SA + bucket exist whether or
# not a server is lit), so unlike the per-instance stop+get binding it lives in Terraform.
resource "google_storage_bucket_iam_member" "vm_heartbeat_writer" {
  bucket = google_storage_bucket.heartbeats.name
  role   = "roles/storage.objectUser"
  member = "serviceAccount:${google_service_account.vm.email}"
}

# Write-only logging so the VM's startup-script/system logs land in Cloud Logging — the live run had
# to read the serial console because this flush was denied. Debuggability, not capability: logWriter
# grants no read of anything.
resource "google_project_iam_member" "vm_log_writer" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.vm.email}"
}
