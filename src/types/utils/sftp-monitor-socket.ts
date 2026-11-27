import type { Server } from "node:net";

export type SftpMonitorSocketDependencies = { server: Server; socketPath: string };
