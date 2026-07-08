# Terraform + provider pinning and the remote state backend (ADR 0013 D1, layout per ADR 0015).
#
# CONTINUITY: this deployment IS the original single-root `infra/gcp` configuration, migrated to the
# modules layout — bucket and prefix are byte-identical so it attaches to the existing state, and
# moved.tf maps every resource to its module address. Do not change them.
#
# The state bucket is the one bootstrap exception: it must exist BEFORE `terraform init` (a bucket
# cannot live in the very state it backs), so it is created once by hand and is NOT managed by this
# configuration. See infra/README.md.

terraform {
  required_version = ">= 1.6"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }

  backend "gcs" {
    bucket = "bonfire-servers-tfstate" # one-time bootstrap bucket; see infra/README.md
    prefix = "gcp/platform"            # unchanged from the pre-ADR-0015 root — state continuity
  }
}
