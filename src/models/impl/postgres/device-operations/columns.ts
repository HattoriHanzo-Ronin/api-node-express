import PostgresDbUtils from "../../../../utils/postgres-db-utils.js";

const DEVICE_OPERATIONS_COLUMNS = {
    insert: PostgresDbUtils.createColumnSet(
        [{ name: "device_id", cast: "uuid" }, { name: "type" }, { name: "device_data" }],
        "device_operations"
    )
};

const DEVICE_OPERATION_ITEMS_COLUMNS = {
    insert: PostgresDbUtils.createColumnSet(
        [
            { name: "operation_id", cast: "uuid" },
            { name: "router_id", cast: "uuid" },
            { name: "action" },
            { name: "ctype", cast: "connection_ctype_enum" },
            { name: "key" },
            { name: "position" }
        ],
        "device_operation_items"
    )
};

export { DEVICE_OPERATIONS_COLUMNS, DEVICE_OPERATION_ITEMS_COLUMNS };
