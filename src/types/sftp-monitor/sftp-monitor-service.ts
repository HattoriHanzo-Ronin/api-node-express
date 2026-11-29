export type SftpMonitorError = {
    type: "error";
    userId: string;
    timestamp: number;
    error: "EXDEV";
    origin: string;
    destination: string;
};

export type SftpMonitorReady = { ready: boolean };

export type SftpMonitorMessage = { message: string };

export type SftpMonitorWait = { signal?: AbortSignal; wait?: boolean };

export type SftpMonitorSearch = Omit<SftpMonitorError, "type">;
