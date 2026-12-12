export const roles = ['passenger', 'operator', 'admin'] as const;
export type Role = (typeof roles)[number];
