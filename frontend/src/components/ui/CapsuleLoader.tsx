import { cn } from "../../lib/utils";

interface CapsuleLoaderProps {
  text?: string;
  size?: "md" | "sm";
  className?: string;
}

export function CapsuleLoader({ text, size = "md", className }: CapsuleLoaderProps) {
  const isSmall = size === "sm";

  return (
    <span
      role="status"
      aria-live="polite"
      data-testid={isSmall ? "capsule-loader-sm" : "capsule-loader"}
      className={cn("inline-flex items-center justify-center gap-3", isSmall && "gap-1.5", className)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center",
          isSmall ? "h-[20px] w-[20px]" : "h-[44px] w-[44px]"
        )}
      >
        {/* Two staggered expanding radar pulse rings */}
        <span
          className={cn(
            "pointer-events-none absolute inset-0 rounded-full",
            isSmall ? "capsule-loader-ring-sm" : "capsule-loader-ring"
          )}
        />
        <span
          className={cn(
            "pointer-events-none absolute inset-0 rounded-full capsule-loader-ring-staggered",
            isSmall ? "capsule-loader-ring-sm" : "capsule-loader-ring"
          )}
        />

        {/* Soft warm drop shadow underneath */}
        {!isSmall && (
          <span className="capsule-loader-shadow pointer-events-none absolute bottom-[2px] h-[5px] w-[18px] rounded-full" />
        )}

        {/* 3D two-tone glossy vertical capsule */}
        <span
          className={cn(
            "relative z-10 inline-flex flex-col overflow-hidden rounded-full",
            isSmall
              ? "capsule-loader-pill-sm h-[14px] w-[7px]"
              : "capsule-loader-pill h-[30px] w-[14px]"
          )}
          style={{
            boxShadow: isSmall
              ? "0 1.5px 4px rgba(74, 120, 111, 0.35), 0 1px 2px rgba(30, 46, 42, 0.16)"
              : "0 4px 10px -2px rgba(74, 120, 111, 0.38), 0 2px 5px rgba(30, 46, 42, 0.18)",
          }}
        >
          {/* Top half: glossy cream-mist radial gradient */}
          <span
            className="block h-1/2 w-full"
            style={{
              background:
                "radial-gradient(circle at 35% 30%, #FFFFFF 0%, #EFF4F0 55%, #DCE6DF 100%)",
            }}
          />
          {/* Bottom half: glossy sage green radial gradient */}
          <span
            className="block h-1/2 w-full"
            style={{
              background:
                "radial-gradient(circle at 35% 30%, #6FA096 0%, #4A786F 55%, #345952 100%)",
            }}
          />
          {/* Subtle vertical specular gloss highlight on the left edge */}
          <span
            className={cn(
              "pointer-events-none absolute rounded-full",
              isSmall
                ? "bottom-[1.5px] left-[1.2px] top-[1.5px] w-[1.5px]"
                : "bottom-[3px] left-[2.5px] top-[3px] w-[3px]"
            )}
            style={{
              background:
                "linear-gradient(180deg, rgba(255, 255, 255, 0.85) 0%, rgba(255, 255, 255, 0.18) 100%)",
            }}
          />
        </span>
      </span>

      {text && (
        <span
          className={cn(
            "text-[var(--text-secondary)]",
            isSmall ? "text-xs" : "text-sm font-medium"
          )}
        >
          {text}
        </span>
      )}
    </span>
  );
}
