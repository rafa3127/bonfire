# Terraform + provider pinning and the remote state backend (ADR 0013 D1).
#
# State lives in a GCS bucket so the footprint is reproducible across machines and survives loss of the
# local checkout. The state bucket is the one bootstrap exception: it must exist BEFORE `terraform init`
# (a bucket cannot live in the very state it backs), so it is created once by hand and is NOT managed by
# this configuration. See README.

terraform {
  required_version = ">= 1.6"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }

  backend "gcs" {
    bucket = "bonfire-servers-tfstate" # one-time bootstrap bucket; see README
    prefix = "gcp/platform"
  }
}
