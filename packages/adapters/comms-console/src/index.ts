// @bonfire/comms-console — ConsoleComms implements CommunicationPort (pino + stdin).

export const COMMS_CONSOLE_PACKAGE = '@bonfire/comms-console' as const;

export { ConsoleComms } from './console-comms.js';
export type { ConsoleCommsOptions } from './console-comms.js';
export { formatNotification } from './format.js';
export { parseInboundCommand } from './parse.js';
