const environment = process.env;
const read = (key) => environment[key]?.trim();
const required = [
  "VITE_SUPABASE_URL",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
];
const missing = required.filter((key) => !read(key));
if (missing.length) throw new Error(`Missing deployment settings: ${missing.join(", ")}.`);

const browserUrl = new URL(read("VITE_SUPABASE_URL"));
const runtimeUrl = new URL(read("SUPABASE_URL"));
const browserKey = read("VITE_SUPABASE_PUBLISHABLE_KEY");
if (browserUrl.href !== runtimeUrl.href || browserKey !== read("SUPABASE_PUBLISHABLE_KEY")) {
  throw new Error("Use the same Supabase URL and publishable key in build and runtime settings.");
}
if (browserUrl.hostname === "xkahgaibcogyboqpxgdi.supabase.co") {
  throw new Error("Select the standalone Supabase project for this Vercel build.");
}
if (
  environment.VERCEL_ENV === "production" &&
  browserUrl.href !== "https://cqbxzaglyayavlyjekny.supabase.co/"
) {
  throw new Error("The production build requires the SIMEX Attendance standalone project.");
}
if (
  !browserKey.startsWith("sb_publishable_") ||
  browserKey === read("SUPABASE_SERVICE_ROLE_KEY") ||
  Object.keys(environment).some((key) => key.startsWith("VITE_") && /SECRET|SERVICE_ROLE/.test(key))
) {
  throw new Error("Use a public Supabase publishable key and keep privileged keys server-side.");
}
