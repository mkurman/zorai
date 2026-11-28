import type { ThreadManagedSecurityLevel } from "./threadRuntimeActions";

const SHIELD_FILL: Record<ThreadManagedSecurityLevel, number> = {
  highest: 1,
  moderate: 0.64,
  lowest: 0.3,
  yolo: 0,
};

export function securityShieldFill(level: ThreadManagedSecurityLevel): number {
  return SHIELD_FILL[level];
}
