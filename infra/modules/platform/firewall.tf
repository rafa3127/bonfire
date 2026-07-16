# Firewall (ADR 0011 D3) — open ONLY the game's public UDP surface to players; leave REST (8212) and
# RCON (25575) closed. GCP ingress is default-deny, so this additive rule is the entire public surface:
# the plaintext Basic-auth REST credential never crosses the internet because REST is never publicly
# reachable (the in-VM agent reaches it over loopback via host networking).
#
# The query port is part of that surface (found live): a community/crossplay server answers discovery
# and join negotiation on it, and with only the game port open the console join flow died silently —
# dropped at the fabric, invisible even to tcpdump on the VM.
#
# NOTE this is one of TWO firewalls (ADR 0011 amendment): COS's own host iptables is the other, opened
# per-boot by the startup script from the spec's UDP ports. This rule covers the GCP fabric layer only.
#
# The rule targets the `bonfire-game` network tag, which `GceCompute` stamps on every VM it provisions
# (DEFAULT_NETWORK_TAG) — so the rule applies to game servers and nothing else.

resource "google_compute_firewall" "game_udp" {
  name      = var.firewall_rule_name
  network   = var.network
  direction = "INGRESS"

  allow {
    protocol = "udp"
    # The union of the deployment's game ports (ADR 0019 D3) plus the query port, one rule for one
    # tag: every game VM carries the same tag, so the watchdog sweeps them all with zero changes.
    ports = concat([for port in var.game_udp_ports : tostring(port)], [tostring(var.query_udp_port)])
  }

  target_tags   = [var.game_network_tag]
  source_ranges = ["0.0.0.0/0"]

  depends_on = [google_project_service.enabled]
}
