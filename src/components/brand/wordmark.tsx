import { branding } from "@/lib/branding";
import { cn } from "@/lib/utils";

export function Wordmark({
  className,
  inverted = false,
}: {
  className?: string;
  inverted?: boolean;
}) {
  if (branding.logoUrl) {
    return (
      <img src={branding.logoUrl} alt={branding.company} className={cn("h-8 w-auto", className)} />
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span aria-hidden="true" className="h-6 w-1.5 rounded-sm bg-brand" />
      <span
        className={cn(
          "text-xl font-extrabold tracking-[0.18em]",
          inverted ? "text-navy-foreground" : "text-navy",
        )}
      >
        {branding.wordmark}
      </span>
    </span>
  );
}
