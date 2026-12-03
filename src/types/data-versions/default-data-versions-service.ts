import type DataVersionsModel from "../../models/data-versions-model.js";

export type DataVersionsServiceDependencies<Transaction> = { dataVersionsModel: DataVersionsModel<Transaction> };
