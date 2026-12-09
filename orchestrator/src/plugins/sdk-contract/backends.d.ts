// Generated from packages/sdk/src/contract/backends.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
import type { BackendCapabilities, PermissionModel, RateLimitReporting } from '../../backends/types.js';
import type { CatalogModel } from '../../backends/catalog-model.js';
import type { ReasoningControl } from '../../backends/reasoning-control.js';
/** A subject the provider has not seen work on the real program (`declares.unverified`). */
export type PluginBackendUnverified = {
    subject: 'session' | 'mcp' | 'permissions' | 'sign-in' | 'models' | 'extension-requests' | 'credential-dirs' | 'binary-identity';
    note: string;
};
/**
 * The catalogue of backends, accounts and models, as the Providers page and the
 * agents' tools read it.
 */
export type PluginBackendCatalog = {
    backends: {
        signedIn: boolean | null;
        id: string;
        label: string;
        vendor?: string;
        brand?: string;
        icon?: string;
        models: CatalogModel[];
        defaultModel: string | null;
        custom?: boolean;
        slugPrefixes?: string[];
        permissionModel: PermissionModel;
        rateLimitReporting: RateLimitReporting;
        accountUsage: boolean;
        sessionResumable: boolean;
        selfManagedPermissions?: boolean;
        permissionModeApplied?: boolean;
        supportedPermissionModes?: string[];
        /** Modes left out of `supportedPermissionModes` on this machine, and why: `fenced` = Timon's isolation turns their judge off. */
        modeUnavailable?: {
            [mode: string]: 'fenced';
        };
        remote?: boolean;
        capabilities: BackendCapabilities;
        nativeCompact?: boolean;
        subscription?: {
            note: string;
            planMaxToggle?: boolean;
        };
        instanceOf?: string;
        account?: {
            id: string;
            name: string;
        };
        thinkingControls?: ReasoningControl['type'][];
        signInCommand?: string;
        signInThen?: string;
        unverified?: PluginBackendUnverified[];
    }[];
    defaultBackend: string | null;
    modelBrands: {
        match: string;
        brand: string;
    }[];
};
