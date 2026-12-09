import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

/**
 * Throws on purpose, so an admin can check the whole error pipeline on the live site: the error page with its
 * reference, the server error and the browser's report in Logs, the group in Errors, and the alert email.
 */
export default async function TestError() {
  await requireAdmin();
  throw new Error("Test error from the back office: this is what an error looks like");
}
