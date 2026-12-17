export type SftpStorageError = "EDQUOT" | "ENOSPC";

export type SftpMonitorError = { type: "error"; userId: string; timestamp: number } & (
    { error: "EXDEV"; origin: string; destination: string } | { error: SftpStorageError }
);

export type SftpMonitorReady = { ready: boolean };

export type SftpMonitorMessage = { message: string };

export type SftpMonitorWait = { signal?: AbortSignal; wait?: boolean };

export type SftpMonitorSearch = Pick<SftpMonitorError, "userId" | "timestamp"> &
    (
        | { error: "EXDEV"; origin: string; destination: string; includeStorage?: boolean }
        | { error: SftpStorageError | "storage" }
    );
