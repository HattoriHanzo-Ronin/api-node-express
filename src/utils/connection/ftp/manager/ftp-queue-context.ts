import { AsyncLocalStorage } from "node:async_hooks";
import type { FtpQueueObserver } from "../../../../types/ftp/ftp-pooled-connection-manager.js";

const FTP_QUEUE_CONTEXT = new AsyncLocalStorage<FtpQueueObserver>();

export default FTP_QUEUE_CONTEXT;
