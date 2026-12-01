import { describe, expect, expectTypeOf, it } from "vitest";
import type { UserAcl, UserRolesMapperParams } from "../../src/types/user-roles/user-roles-mapper.js";
import UserRolesMapper from "../../src/mappers/impl/default-user-roles-mapper.js";

describe("UserRolesMapper", () => {
    it("requires scope for ADMIN in the grouped contracts", () => {
        expectTypeOf<{ roles: ["ADMIN"] }>().not.toExtend<UserAcl>();
        expectTypeOf<{ userId: string; roles: ["ADMIN"] }>().not.toExtend<UserRolesMapperParams>();
        expectTypeOf<{ userId: string; roles: ["FTP", "ADMIN"]; scope: ["NET"] }>().toExtend<UserRolesMapperParams>();
    });

    it("preserves role order and scope when ADMIN is the first row", () => {
        expect(
            UserRolesMapper.rolesByUsersToDomain([
                { user_id: "1", role: "ADMIN", scope: "FTP,NET" },
                { user_id: "1", role: "NET", scope: null }
            ]).get("1")
        ).toEqual({ roles: ["ADMIN", "NET"], scope: ["FTP", "NET"] });
    });

    it("groups roles by user and splits the admin scope", () => {
        const source = [
            { user_id: "1", role: "FTP" as const, scope: null },
            { user_id: "1", role: "ADMIN" as const, scope: "FTP,NET" },
            { user_id: "2", role: "NET" as const, scope: null }
        ];
        expect(UserRolesMapper.rolesByUsersToDomain(source)).toEqual(
            new Map([
                ["1", { roles: ["FTP", "ADMIN"], scope: ["FTP", "NET"] }],
                ["2", { roles: ["NET"] }]
            ])
        );
    });

    it("serializes scope only for admin roles", () => {
        expect(
            UserRolesMapper.rolesToPersistence({ userId: "1", roles: ["FTP", "ADMIN"], scope: ["FTP", "NET"] })
        ).toEqual([
            { user_id: "1", role: "FTP", scope: null },
            { user_id: "1", role: "ADMIN", scope: "FTP,NET" }
        ]);
    });
});
