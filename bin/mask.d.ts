export interface MaskOptions {
    templateExpressions?: boolean;
}
export declare function maskNonCode(source: string, options?: MaskOptions): string;
