export const PROFILE_FIELDS = {
  email: "Email",
  present_address: "Present address",
  permanent_address: "Permanent address",
  emergency_name: "Emergency contact name",
  emergency_mobile: "Emergency contact number",
  notes: "Remarks",
} as const;

export const PAYMENT_FIELDS = {
  method: "Payment method",
  bkash_number: "bKash number",
  bkash_name: "bKash account holder",
  bank_name: "Bank name",
  bank_holder: "Bank account holder",
  bank_number: "Bank account number",
  branch: "Bank branch",
  routing: "Routing number",
} as const;

export const PAYMENT_METHODS = { cash: "Cash", bkash: "bKash", bank: "Bank transfer" } as const;
export type ProfileDetails = Partial<Record<keyof typeof PROFILE_FIELDS, string>>;
export type PaymentDetails = Partial<Record<keyof typeof PAYMENT_FIELDS, string>>;
export type PaymentAccess = { allowed: boolean; administer: boolean; export: boolean };

export const cleanMobile = (value: string) =>
  value
    .trim()
    .replace(/[\s()-]/g, "")
    .replace(/^00880/, "+880");
export const validMobile = (value: string) => /^(?:\+?880|0)1\d{9}$/.test(cleanMobile(value));

export function cleanProfile(value: ProfileDetails) {
  const profile = Object.fromEntries(
    Object.entries(value)
      .map(([key, text]) => [key, text.trim()])
      .filter(([, text]) => text),
  ) as ProfileDetails;
  if (profile.emergency_mobile) profile.emergency_mobile = cleanMobile(profile.emergency_mobile);
  return profile;
}

export function profileIssue(value: ProfileDetails) {
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email))
    return "Enter a valid email address.";
  if (value.emergency_mobile && !validMobile(value.emergency_mobile))
    return "Enter a valid Bangladesh emergency contact number.";
  if (Object.values(value).some((text) => text.length > 500))
    return "Keep each detail to 500 characters or fewer.";
  return null;
}

export function cleanPayment(value: PaymentDetails) {
  const payment = Object.fromEntries(
    Object.entries(value)
      .map(([key, text]) => [key, text.trim()])
      .filter(([, text]) => text),
  ) as PaymentDetails;
  if (payment.bkash_number) payment.bkash_number = cleanMobile(payment.bkash_number);
  const method = payment.method?.toLowerCase();
  if (method === "bank transfer" || method === "bank_transfer") payment.method = "bank";
  else if (method) payment.method = method;
  return payment;
}

export function paymentIssue(value: PaymentDetails) {
  if (value.method && !Object.hasOwn(PAYMENT_METHODS, value.method))
    return "Choose Cash, bKash or Bank transfer.";
  if (value.bkash_number && !validMobile(value.bkash_number))
    return "Enter a valid Bangladesh bKash number.";
  if (value.bank_number && !/^\d[\d -]{0,39}$/.test(value.bank_number))
    return "Enter a valid bank account number as text.";
  if (value.routing && !/^\d{9}$/.test(value.routing))
    return "Enter a 9-digit bank routing number.";
  if (Object.values(value).some((text) => text.length > 180))
    return "Keep each payment detail to 180 characters or fewer.";
  return null;
}
