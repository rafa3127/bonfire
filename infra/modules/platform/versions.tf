# Module-level provider requirement only — version pinning and the state backend live in each
# deployment root (ADR 0015: modules are pieces, deployments are composition roots).

terraform {
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }
}
