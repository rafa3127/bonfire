// OperationsGate (ADR 0016 D1) — in-process truth about a lifecycle saga THIS host is running.
// wake/hibernate drive the VM through raw compute states that mislead when read in isolation (a
// mid-wake VM reads TERMINATED: "resting"), and the process answering commands is the very process
// executing the saga — so the handler consults this gate before trusting a compute snapshot, and
// brackets its own long orchestrations with begin/end. In-process on purpose: the deferred work
// rides the single Cloud Run instance (ADR 0014 D3); if the instance dies mid-saga the latch is
// lost and behavior degrades to the raw snapshot — accepted (see the ADR's alternatives).

export type OperationKind = 'wake' | 'hibernate';

export interface InFlightOperation {
  readonly kind: OperationKind;
  readonly startedAt: Date;
}

export interface OperationsGate {
  current(): InFlightOperation | null;
  begin(kind: OperationKind, at: Date): void;
  end(): void;
}

export class InMemoryOperationsGate implements OperationsGate {
  private op: InFlightOperation | null = null;

  current(): InFlightOperation | null {
    return this.op;
  }

  begin(kind: OperationKind, at: Date): void {
    this.op = { kind, startedAt: at };
  }

  end(): void {
    this.op = null;
  }
}
