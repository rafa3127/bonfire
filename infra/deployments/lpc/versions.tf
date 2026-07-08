# Terraform + provider pinning and the remote state backend (ADR 0013 D1, layout per ADR 0015).
#
# This deployment has its OWN state — that is the whole point (ADR 0015 D2): applying or destroying
# lpc can never touch big-school. lpc shares big-school's GCP project (same billing, accepted), so it
# reuses the existing tfstate bucket under its OWN prefix — separate state, no extra bootstrap. The
# backend block cannot interpolate variables, so both values are hardcoded here on purpose.

terraform {
  required_version = ">= 1.6"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }

  backend "gcs" {
    bucket = "bonfire-servers-tfstate"
    prefix = "gcp/lpc" # NOT gcp/platform — that prefix is big-school's state
  }
}
