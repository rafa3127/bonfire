# Deployment composition root (ADR 0015): the `lpc` instance of the Bonfire platform — the LPC
# friends-group deployment. It SHARES big-school's GCP project (same billing, accepted), so its tfvars
# overrides every colliding name (`bonfire-lpc-*`) and its network tag is distinct — each watchdog
# sweeps only its own deployment's VMs. Composes the three pieces; ONE `terraform apply` here
# materializes the whole graph. Modules are never applied separately.

module "platform" {
  source = "../../modules/platform"

  project_id            = var.project_id
  region                = var.region
  save_bucket_name      = var.save_bucket_name
  heartbeat_bucket_name = var.heartbeat_bucket_name
  network               = var.network
  game_network_tag      = var.game_network_tag
  game_udp_ports        = var.game_udp_ports
  query_udp_port        = var.query_udp_port
  vm_service_account_id = var.vm_service_account_id
  vm_self_stop_role_id  = var.vm_self_stop_role_id
  firewall_rule_name    = var.firewall_rule_name
  image_repository_id   = var.image_repository_id
}

module "watchdog" {
  source = "../../modules/watchdog"

  project_id                  = var.project_id
  region                      = var.region
  game_zone                   = var.game_zone
  watchdog_image              = var.watchdog_image
  watchdog_service_account_id = var.watchdog_service_account_id
  service_name                = var.watchdog_service_name
  scheduler_job_name          = var.scheduler_job_name
  sweep_schedule              = var.sweep_schedule
  hibernate_grace_ms          = var.hibernate_grace_ms
  stale_heartbeat_ms          = var.stale_heartbeat_ms
  game_network_tag            = var.game_network_tag
  save_bucket_name            = module.platform.save_bucket_name
  heartbeat_bucket_name       = module.platform.heartbeat_bucket_name

  depends_on = [module.platform] # APIs before services
}

module "discord" {
  source = "../../modules/discord-frontdoor"

  project_id                  = var.project_id
  region                      = var.region
  game_zone                   = var.game_zone
  discord_image               = var.discord_image
  discord_service_account_id  = var.discord_service_account_id
  service_name                = var.discord_service_name
  discord_public_key          = var.discord_public_key
  discord_app_id              = var.discord_app_id
  discord_channel_webhook_url = var.discord_channel_webhook_url
  discord_channel_id          = var.discord_channel_id
  admin_password              = var.admin_password
  server_password             = var.server_password
  server_name                 = var.server_name
  instance_name               = var.instance_name
  agent_image                 = var.agent_image
  game_network_tag            = var.game_network_tag

  # Second game (ADR 0019): lpc does not activate Astroneer yet — these stay null until its tfvars
  # flips astroneer_channel_id (and supplies the group's secrets).
  astroneer_channel_id          = var.astroneer_channel_id
  astroneer_channel_webhook_url = var.astroneer_channel_webhook_url
  astroneer_server_password     = var.astroneer_server_password
  astroneer_console_password    = var.astroneer_console_password
  astroneer_owner_name          = var.astroneer_owner_name
  astroneer_agent_image         = var.astroneer_agent_image
  astroneer_image               = var.astroneer_image
  astroneer_game_port           = var.astroneer_game_port
  astroneer_ember_grace_ms      = var.astroneer_ember_grace_ms
  astroneer_server_name         = var.astroneer_server_name
  astroneer_instance_name       = var.astroneer_instance_name

  save_bucket_name         = module.platform.save_bucket_name
  heartbeat_bucket_name    = module.platform.heartbeat_bucket_name
  vm_service_account_email = module.platform.vm_service_account_email
  vm_service_account_name  = module.platform.vm_service_account_name
  vm_self_stop_role_id     = module.platform.vm_self_stop_role_id

  depends_on = [module.platform] # APIs before services
}
