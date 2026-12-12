import { Link } from "@tanstack/react-router";
import { Menu, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

export type HeadOfficeView =
  | "dashboard"
  | "attendance"
  | "daily"
  | "employees"
  | "overtime"
  | "leave"
  | "payroll"
  | "reports"
  | "settings";
export type WorkspaceLink = {
  label: string;
  short?: string;
  icon: LucideIcon;
  active: boolean;
  to: string;
  search?: { view: HeadOfficeView };
};
type Group = { label: string; items: WorkspaceLink[] };

function NavigationLink({
  item,
  mobile = false,
  close,
}: {
  item: WorkspaceLink;
  mobile?: boolean;
  close?: () => void;
}) {
  return (
    <Link
      to={item.to}
      search={item.search ?? {}}
      onClick={close}
      aria-current={item.active ? "page" : undefined}
      aria-label={item.label}
      className={cn(
        mobile
          ? "flex min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 rounded-md px-0.5 text-center text-xs leading-tight"
          : "flex min-h-11 min-w-0 items-center gap-3 rounded-md px-2.5 py-2 text-sm",
        "font-medium text-muted-foreground hover:bg-muted",
        item.active && "bg-navy/8 font-semibold text-navy",
      )}
    >
      <item.icon className="size-[18px] shrink-0" aria-hidden="true" />
      <span className={mobile ? "max-w-full" : "min-w-0"}>
        {mobile ? (item.short ?? item.label) : item.label}
      </span>
    </Link>
  );
}

export function WorkspaceShell({
  department,
  groups,
  primary,
  context,
  children,
}: {
  department: string;
  groups: Group[];
  primary: WorkspaceLink[];
  context?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const name = `${department} pages`;
  const primaryDestinations = new Set(primary.map((item) => item.label));
  const more = groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !primaryDestinations.has(item.label)),
    }))
    .filter((group) => group.items.length);
  const moreActive = more.some((group) => group.items.some((item) => item.active));

  return (
    <div className="workspace-layout min-w-0">
      <aside className="sticky top-[calc(4.75rem+env(safe-area-inset-top))] hidden max-h-[calc(100dvh-6rem)] self-start overflow-y-auto rounded-xl border bg-card p-3 lg:block print:!hidden">
        <nav aria-label={name} className="grid gap-3">
          <Link
            to="/modules"
            className="rounded-md px-2.5 py-2 text-sm font-semibold text-navy hover:bg-muted"
          >
            {department}
            <span className="block text-xs font-normal text-muted-foreground">
              Switch department
            </span>
          </Link>
          {groups
            .filter((group) => group.items.length)
            .map((group) => (
              <div key={group.label} className="grid gap-0.5">
                <p className="px-2.5 pb-0.5 text-xs font-medium text-muted-foreground">
                  {group.label}
                </p>
                {group.items.map((item) => (
                  <NavigationLink key={item.label} item={item} />
                ))}
              </div>
            ))}
        </nav>
      </aside>
      <div className="workspace-content min-w-0 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0 print:pb-0">
        <div className="workspace-context print:hidden">
          <div className="min-w-0">
            <p className="text-xs font-medium text-muted-foreground">Department</p>
            <Link
              to="/modules"
              className="text-sm font-semibold text-navy underline-offset-4 hover:underline"
            >
              {department}
            </Link>
          </div>
          {context}
        </div>
        {children}
      </div>
      <nav
        aria-label={name}
        className="fixed inset-x-0 bottom-0 z-30 flex items-stretch gap-0.5 border-t bg-card px-2 pt-1 pb-[max(.25rem,env(safe-area-inset-bottom))] lg:hidden print:hidden [&>*]:flex-1"
      >
        {primary.map((item) => (
          <NavigationLink key={item.label} item={item} mobile />
        ))}
        {!!more.length && (
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className={cn(
                  "flex h-auto min-h-16 min-w-0 flex-col items-center justify-center gap-1.5 px-1 text-xs text-muted-foreground",
                  moreActive && "bg-navy/8 text-navy",
                )}
              >
                <Menu className="size-[18px]" aria-hidden="true" /> More
              </Button>
            </SheetTrigger>
            <SheetContent
              side="bottom"
              className="rounded-t-xl pb-[max(1rem,env(safe-area-inset-bottom))]"
            >
              <SheetHeader className="px-0">
                <SheetTitle>{department} menu</SheetTitle>
              </SheetHeader>
              <div className="grid gap-4">
                {more.map((group) => (
                  <div key={group.label}>
                    <p className="mb-1 text-xs font-medium text-muted-foreground">{group.label}</p>
                    <div className="grid grid-cols-2 gap-1">
                      {group.items.map((item) => (
                        <NavigationLink key={item.label} item={item} close={() => setOpen(false)} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </SheetContent>
          </Sheet>
        )}
      </nav>
    </div>
  );
}
