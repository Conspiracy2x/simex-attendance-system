import { useQuery } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { dhakaNow, formatDate } from "@/lib/attendance-rules";
import { PROFILE_FIELDS, type ProfileDetails } from "@/lib/employee-fields";
import { EMPLOYEE_STATUS_LABELS, type EmployeeStatus } from "@/lib/employee-lifecycle";
import { usePayrollAccess } from "@/lib/payroll/api";
import { printQrCards, qrPng } from "@/lib/qr-print";
import { unwrap, type Employee, type Site } from "@/lib/site-office";
import { useSiteOffice } from "./context";
import { EmployeeAttendanceHistory } from "./employee-attendance-history";
import { EmployeePayment } from "./employee-payment";
import { PayrollProfile } from "./payroll-profile";

const employment: Record<string, string> = {
  permanent: "Permanent",
  contract: "Contractual",
  daily: "Daily worker",
  temporary: "Temporary",
};

export function EmployeeProfile({
  employee,
  site,
  team,
  onEdit,
  onWorkSettings,
  onClose,
}: {
  employee: Employee;
  site: Site;
  team: string;
  onEdit?: () => void;
  onWorkSettings?: () => void;
  onClose: () => void;
}) {
  const payroll = usePayrollAccess();
  const salary = !payroll.isError && payroll.data?.capabilities.includes("view") === true;
  const [tab, setTab] = useState("info");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="grid-cols-[minmax(0,1fr)] gap-4 sm:max-w-4xl">
        <DialogHeader className="min-w-0 pr-8 text-left">
          <DialogTitle className="break-words text-xl">{employee.full_name}</DialogTitle>
          <DialogDescription className="break-words">
            {employee.employee_code} · {site.name}
          </DialogDescription>
        </DialogHeader>
        <Tabs
          value={tab === "salary" && !salary ? "info" : tab}
          onValueChange={setTab}
          className="min-w-0"
        >
          <TabsList
            aria-label="Employee profile"
            className={`grid h-auto w-full gap-1 ${salary ? "grid-cols-3" : "grid-cols-2"}`}
          >
            <TabsTrigger value="info" className="min-h-11">
              Info
            </TabsTrigger>
            <TabsTrigger value="attendance" className="min-h-11">
              Attendance
            </TabsTrigger>
            {salary && (
              <TabsTrigger value="salary" className="min-h-11">
                Salary
              </TabsTrigger>
            )}
          </TabsList>
          <TabsContent value="info" className="mt-4">
            <EmployeeInfo
              employee={employee}
              site={site}
              team={team}
              {...(onEdit ? { onEdit } : {})}
              {...(onWorkSettings ? { onWorkSettings } : {})}
            />
          </TabsContent>
          <TabsContent value="attendance" className="mt-4">
            <EmployeeAttendanceHistory employee={employee} site={site} />
          </TabsContent>
          {salary && (
            <TabsContent value="salary" className="mt-4">
              <PayrollProfile employee={employee.id} site={site.id} />
            </TabsContent>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function EmployeeInfo({
  employee,
  site,
  team,
  onEdit,
  onWorkSettings,
}: {
  employee: Employee;
  site: Site;
  team: string;
  onEdit?: () => void;
  onWorkSettings?: () => void;
}) {
  const { transferSites: sites } = useSiteOffice();
  const profile = (employee.profile_details ?? {}) as ProfileDetails;
  const moves = useQuery({
    queryKey: ["site-office", "employee-transfers", employee.id],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("employee_transfers")
          .select("*")
          .eq("employee_id", employee.id)
          .order("moved_at", { ascending: false })
          .limit(20),
      ),
  });
  const [qrVisible, setQrVisible] = useState(false);
  const qr = useQuery({
    queryKey: ["employee-qr", employee.id, employee.qr_token],
    queryFn: () => qrPng(employee.qr_token),
    enabled: qrVisible,
    retry: false,
  });
  const siteName = (id: string | null) =>
    sites.find((location) => location.id === id)?.name ?? "another location";
  const text = (key: keyof ProfileDetails) => profile[key] ?? "";
  return (
    <div className="grid min-w-0 gap-4">
      <section className="grid gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Personal information</h3>
          {onWorkSettings && (
            <Button variant="outline" onClick={onWorkSettings}>
              Working arrangements
            </Button>
          )}
          {onEdit && (
            <Button variant="outline" onClick={onEdit}>
              Edit employee
            </Button>
          )}
        </div>
        <Details
          fields={[
            ["Employee ID", employee.employee_code],
            ["Full name", employee.full_name],
            ["Mobile", employee.mobile_number],
            ...(
              [
                "email",
                "present_address",
                "permanent_address",
                "emergency_name",
                "emergency_mobile",
              ] as const
            ).map((key): [string, string] => [PROFILE_FIELDS[key], text(key)]),
          ]}
        />
      </section>
      <section className="grid gap-3 rounded-lg border bg-card p-4">
        <h3 className="font-semibold">Employment information</h3>
        <Details
          fields={[
            ["Work location", site.name],
            ["Team", team],
            ["Staff Type", employee.staff_type ?? ""],
            ["Designation", employee.designation],
            ["Employment type", employment[employee.employment_type] ?? employee.employment_type],
            ["Joining date", employee.joining_date ? formatDate(employee.joining_date) : ""],
            [
              "Status",
              EMPLOYEE_STATUS_LABELS[employee.status as EmployeeStatus] ?? employee.status,
            ],
            ["Remarks", text("notes")],
          ]}
        />
        <div className="grid gap-2 border-t pt-3">
          <h4 className="text-sm font-semibold">Transfer history</h4>
          {moves.isPending ? (
            <p className="text-sm">Loading transfers…</p>
          ) : moves.isError ? (
            <Button
              variant="outline"
              className="justify-self-start"
              onClick={() => void moves.refetch()}
            >
              Retry transfers
            </Button>
          ) : moves.data.length ? (
            <ul className="grid gap-2 text-sm">
              {moves.data.map((move) => (
                <li key={move.id}>
                  {formatDate(dhakaNow(new Date(move.moved_at)).date)} ·{" "}
                  {move.from_site_id === move.to_site_id
                    ? "Changed team"
                    : `${siteName(move.from_site_id)} to ${siteName(move.to_site_id)}`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No transfers recorded.</p>
          )}
        </div>
        <details
          className="grid gap-2 border-t pt-3"
          onToggle={(event) => setQrVisible(event.currentTarget.open)}
        >
          <summary className="min-h-11 cursor-pointer font-medium">Attendance QR code</summary>
          {qr.isError && <p role="alert">The QR code could not be generated.</p>}
          {qr.data && (
            <div className="grid gap-2">
              <img
                src={qr.data}
                alt={`Attendance QR code for ${employee.full_name}`}
                className="size-32 rounded-md border"
              />
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline">
                  <a href={qr.data} download={`${employee.employee_code}-qr.png`}>
                    <Download /> Download QR
                  </a>
                </Button>
                <Button
                  variant="outline"
                  onClick={() =>
                    void printQrCards(
                      [
                        {
                          name: employee.full_name,
                          code: employee.employee_code,
                          token: employee.qr_token,
                        },
                      ],
                      employee.full_name,
                    ).catch(() => toast.error("The QR code could not be printed."))
                  }
                >
                  <Printer /> Print QR
                </Button>
              </div>
            </div>
          )}
        </details>
      </section>
      <section className="grid gap-3 rounded-lg border bg-card p-4">
        <h3 className="font-semibold">Payment information</h3>
        <EmployeePayment site={site} employee={employee} />
      </section>
    </div>
  );
}

function Details({ fields }: { fields: [string, string][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      {fields.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="break-words font-medium">{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
