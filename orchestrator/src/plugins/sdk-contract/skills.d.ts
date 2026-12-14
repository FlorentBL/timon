// Generated from packages/sdk/src/contract/skills.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
export type ScopedSkills = {
    list(): Promise<PluginSkillSummary[]>;
    /** `undefined` when the skill does not exist (or is not visible to a job). */
    get(id: string): Promise<PluginSkill | undefined>;
    put(id: string, content: string): Promise<PluginSkill>;
    /** `true` when the skill existed. */
    rm(id: string): Promise<boolean>;
};
export type PluginSkillSummary = {
    id: string;
    title: string;
    size: number;
    updatedAt: number;
    /** Created by THIS plugin: `put` and `rm` accept it. */
    mine: boolean;
    /** A skill of the product: read-only for every plugin. */
    product: boolean;
};
export type PluginSkill = PluginSkillSummary & {
    content: string;
};
export type PluginSkillErrorCode = 'invalid' | 'not_found' | 'forbidden';
