import { Badge } from "../ui";
import type { User } from "@/db/schema";

export function BillingBadge({ status }: { status: User["billingStatus"] }) {
  const tone = status === "active" || status === "trialing" ? "green" : status === "past_due" ? "amber" : status === "none" ? "neutral" : "red";
  return <Badge tone={tone}>{status === "none" ? "not subscribed" : status.replace("_", " ")}</Badge>;
}

export function SwitchBadge({ user }: { user: Pick<User, "switchEnabled" | "switchStatus" | "switchMode"> }) {
  if (!user.switchEnabled) return <Badge>off</Badge>;
  const tone = user.switchStatus === "active" ? "green" : user.switchStatus === "warning" ? "amber" : "red";
  const label = user.switchStatus === "warning" ? (user.switchMode === "claim" ? "claim pending" : "reminding") : user.switchStatus === "triggered" ? "released" : "on";
  return (
    <Badge tone={tone}>
      {label} · {user.switchMode === "claim" ? "claim" : "check-in"}
    </Badge>
  );
}

export function EmailStatusBadge({ status }: { status: string }) {
  return <Badge tone={status === "sent" ? "green" : status === "failed" ? "red" : "neutral"}>{status}</Badge>;
}
