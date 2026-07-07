// GceInstanceLister — the watchdog's InstanceLister over GCE (ADR 0013 D3). Thin I/O glue: page
// through the configured zone's instances and keep the Bonfire ones (./list-mapping does the pure
// sifting, unit-tested; this class is verified by an env-gated integration test). Zone-scoped on
// purpose: provision creates every game VM in the adapter's configured zone, and the zonal GceCompute
// the sweep acts through could not reach another zone anyway; a multi-zone sweep (aggregatedList +
// per-zone compute) is a deliberate future extension.

import { InstancesClient } from '@google-cloud/compute';
import type { InstanceLister, ServerInstance } from '@bonfire/watchdog';
import { DEFAULT_NETWORK_TAG } from './gce-compute.js';
import { toServerInstance } from './list-mapping.js';

export interface GceInstanceListerOptions {
  project: string;
  zone: string;
  networkTag?: string; // the marker provision stamps on game VMs; defaults to the firewall tag
  instances?: InstancesClient; // injectable (tests / custom auth); defaults to an ADC-based client
}

export class GceInstanceLister implements InstanceLister {
  private readonly project: string;
  private readonly zone: string;
  private readonly networkTag: string;
  private readonly instances: InstancesClient;

  constructor(opts: GceInstanceListerOptions) {
    this.project = opts.project;
    this.zone = opts.zone;
    this.networkTag = opts.networkTag ?? DEFAULT_NETWORK_TAG;
    this.instances = opts.instances ?? new InstancesClient();
  }

  async list(): Promise<ServerInstance[]> {
    const servers: ServerInstance[] = [];
    // listAsync auto-paginates the zonal listing; filtering stays client-side because the GCE list
    // filter cannot express "has this network tag".
    for await (const inst of this.instances.listAsync({ project: this.project, zone: this.zone })) {
      const server = toServerInstance(inst, this.networkTag);
      if (server !== null) servers.push(server);
    }
    return servers;
  }
}
