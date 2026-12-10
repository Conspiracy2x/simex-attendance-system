import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  manageSiteEmployees,
  type EmployeeAction,
  type EmployeeActionResult,
} from "@/lib/employee-lifecycle";
import type { Employee } from "@/lib/site-office";
import { useSiteOffice } from "./context";

type Change = Exclude<EmployeeAction, "review_delete">;
const actionText = {
  delete: "Delete permanently",
  archive: "Archive",
  activate: "Activate",
  deactivate: "Deactivate",
};

export function EmployeeActionDialog({
  site,
  people,
  action,
  onClose,
  onChanged,
  onArchive,
}: {
  site: string;
  people: Employee[];
  action: Change;
  onClose: () => void;
  onChanged: (results: EmployeeActionResult[]) => Promise<void>;
  onArchive: (people: Employee[]) => void;
}) {
  const { access } = useSiteOffice();
  const deleting = action === "delete";
  const ids = people.map((person) => person.id);
  const names = new Map(people.map((person) => [person.id, person.full_name]));
  const review = useQuery({
    queryKey: ["employee-delete-review", access.userId, site, ids],
    queryFn: () => manageSiteEmployees(site, ids, "review_delete"),
    enabled: deleting,
    gcTime: 0,
    retry: false,
  });
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<Awaited<ReturnType<typeof manageSiteEmployees>>>();
  const active = useRef(false);
  const eligible =
    review.data?.results
      .filter((row) => row.outcome === "eligible")
      .map((row) => row.employee_id) ?? [];
  const reviewBlocked = review.data?.results.filter((row) => row.outcome === "blocked") ?? [];
  const failures = response?.results.filter((row) => row.outcome === "blocked") ?? [];
  const protectedIds = new Set(
    [...reviewBlocked, ...failures]
      .filter((row) => /\barchive\b/i.test(row.message ?? ""))
      .map((row) => row.employee_id),
  );
  const archiveOptions = people.filter(
    (person) => person.status !== "archived" && protectedIds.has(person.id),
  );
  const changed =
    response?.results.filter((row) => row.outcome !== "blocked" && row.outcome !== "unchanged")
      .length ?? 0;
  const unchanged = response?.results.filter((row) => row.outcome === "unchanged").length ?? 0;
  const restoring = action === "activate" && people.some((person) => person.status === "archived");
  const label = restoring ? "Restore and activate" : actionText[action];

  async function confirm() {
    if (
      active.current ||
      response ||
      (deleting && (confirmation !== "DELETE" || review.data?.error || !eligible.length))
    )
      return;
    active.current = true;
    setBusy(true);
    try {
      const result = await manageSiteEmployees(site, deleting ? eligible : ids, action, deleting);
      setResponse(result);
      await onChanged(result.results);
    } catch {
      setResponse({
        results: [],
        error: "Could not confirm the action. Refresh the employee list before retrying.",
      });
    } finally {
      setBusy(false);
      active.current = false;
    }
  }

  function reasons(items: EmployeeActionResult[]) {
    return (
      items.length > 0 && (
        <ul className="max-h-44 divide-y overflow-auto rounded-md border px-3 text-sm">
          {items.map((row) => (
            <li className="py-2" key={row.employee_id}>
              <p className="font-medium">{names.get(row.employee_id)}</p>
              <p className="text-muted-foreground">{row.message}</p>
            </li>
          ))}
        </ul>
      )
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !active.current) onClose();
      }}
    >
      <DialogContent className="max-h-[92dvh] min-w-0 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {deleting
              ? "Review permanent deletion"
              : `${label} ${people.length === 1 ? "employee" : "employees"}`}
          </DialogTitle>
          <DialogDescription>
            {people.length === 1 ? people[0]?.full_name : `${people.length} employees selected`}.{" "}
            {deleting
              ? "Deletion is permanent. Employees with protected records can be archived."
              : action === "archive"
                ? "Archived employees stay out of active attendance lists. Their history is kept."
                : action === "activate"
                  ? "These employees can be selected for new attendance."
                  : "Inactive employees stay out of new attendance. Their history is kept."}
          </DialogDescription>
        </DialogHeader>
        {deleting && (
          <>
            {review.isPending && (
              <p role="status" className="text-sm">
                Checking attendance and payroll records…
              </p>
            )}
            {(review.isError || review.data?.error) && (
              <p role="alert" className="text-sm text-destructive">
                {review.data?.error ?? "The deletion check failed. Try again."}
              </p>
            )}
            {review.data && !review.data.error && !response && (
              <p className="text-sm">
                {eligible.length} can be deleted · {reviewBlocked.length} protected or unavailable
              </p>
            )}
            {reasons(reviewBlocked)}
            {!response && eligible.length > 0 && !review.data?.error && (
              <label className="grid gap-1 text-sm font-medium">
                Type DELETE to confirm
                <Input
                  autoComplete="off"
                  value={confirmation}
                  disabled={busy}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </label>
            )}
          </>
        )}
        {response && (
          <div className="grid gap-2" role="status">
            <p className="text-sm font-medium">
              {changed} {deleting ? "deleted" : "updated"}
              {unchanged ? ` · ${unchanged} already had this status` : ""}
              {failures.length ? ` · ${failures.length} blocked` : ""}.
            </p>
            {response.error && <p className="text-sm text-destructive">{response.error}</p>}
            {reasons(failures)}
          </div>
        )}
        <DialogFooter>
          {archiveOptions.length > 0 && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onArchive(archiveOptions)}
            >
              Archive protected employees
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {response ? "Done" : "Cancel"}
          </Button>
          {!response && (
            <Button
              type="button"
              variant={deleting ? "destructive" : "default"}
              disabled={
                busy ||
                (deleting &&
                  (!eligible.length || confirmation !== "DELETE" || !!review.data?.error))
              }
              onClick={() => void confirm()}
            >
              {busy ? "Working…" : deleting ? `Delete ${eligible.length} permanently` : label}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
