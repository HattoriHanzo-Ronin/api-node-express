import PostgresDbUtils from "../../../../utils/postgres-db-utils.js";

const FTP_OPERATIONS_COLUMNS = {
    insert: PostgresDbUtils.createColumnSet(
        [
            { name: "parent_id", cast: "uuid" },
            { name: "user_id", cast: "uuid" },
            { name: "type", cast: "ftp_operation_type_enum" }
        ],
        "ftp_operations"
    )
};

const FTP_OPERATION_ITEMS_COLUMNS = {
    insert: PostgresDbUtils.createColumnSet(
        [{ name: "operation_id", cast: "uuid" }, { name: "source_path" }, { name: "destination_path" }],
        "ftp_operation_items"
    )
};

export { FTP_OPERATIONS_COLUMNS, FTP_OPERATION_ITEMS_COLUMNS };
