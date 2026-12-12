import { useQuery } from "@tanstack/react-query";
import { useSiteOffice } from "@/components/site-office/context";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

import type { PaymentDetails, PaymentAccess } from "./employee-fields";

export async function employeePayment<T = PaymentDetails>(
  site: string,
  action: string,
  employee?: string,
  payload?: PaymentDetails,
) {
  const { data, error } = await supabase.rpc("employee_payment_request", {
    p_site: site,
    p_action: action,
    ...(employee ? { p_subject: employee } : {}),
    ...(payload ? { p_payload: payload } : {}),
  });
  if (error) throw error;
  return data as T;
}

export async function importEmployeesWithPayment(site: string, rows: Json) {
  const { data, error } = await supabase.rpc("import_employees_with_payment", {
    p_site: site,
    p_rows: rows,
  });
  if (error) throw error;
  return data as { employee_code: string }[];
}

export function useEmployeePaymentAccess(site: string) {
  const { access } = useSiteOffice();
  return useQuery({
    queryKey: ["employee-payment", access.userId, site, "access"],
    queryFn: () => employeePayment<PaymentAccess>(site, "access"),
    retry: false,
    refetchOnWindowFocus: "always",
    refetchInterval: 30_000,
    gcTime: 0,
  });
}
