import type { DoctorCtx } from "./contract.js";
export interface AuthorizedOperation {
    /** The second argument is a list whose length the caller must bound and charge. */
    readonly batch: boolean;
    invoke(args: unknown[]): unknown;
}
export interface AuthorizedSdk {
    /** Operation names by ctx group, for building the guest's ctx object. */
    readonly groups: Readonly<Record<string, readonly string[]>>;
    /** A guest-callable operation by "group.name"; undefined when there is none. */
    operation(name: string): AuthorizedOperation | undefined;
    /** The source file a call's work is charged to, or "" when it names none. */
    scopeOf(args: unknown[]): string;
}
export declare function authorizeSdk(ctx: DoctorCtx): AuthorizedSdk;
