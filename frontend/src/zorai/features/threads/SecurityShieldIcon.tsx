import { useId } from "react";
import { securityShieldFill } from "./managedSecurityModel";
import type { ThreadManagedSecurityLevel } from "./threadRuntimeActions";

const SHIELD_PATH = "M12 3 5 6.2v5.3c0 4.6 3 8.4 7 9.5 4-1.1 7-4.9 7-9.5V6.2L12 3z";

export function SecurityShieldIcon({ level, size = 20 }: { level: ThreadManagedSecurityLevel; size?: number }) {
  const clipId = useId().replace(/:/g, "");
  const fill = securityShieldFill(level);
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <rect x="0" y={24 * (1 - fill)} width="24" height={24 * fill} />
        </clipPath>
      </defs>
      <path d={SHIELD_PATH} fill="currentColor" opacity="0.16" />
      <path d={SHIELD_PATH} fill="currentColor" clipPath={`url(#${clipId})`} />
      <path d={SHIELD_PATH} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  );
}
