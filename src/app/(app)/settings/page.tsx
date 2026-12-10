import { DeleteAccountForm } from "@/components/delete-account-form";
import { NameForm } from "@/components/name-form";
import { SignInMethods } from "@/components/sign-in-methods";
import { SubscriptionCard } from "@/components/subscription-card";
import { SwitchForm } from "@/components/switch-form";
import { Card, PageHeader } from "@/components/ui";
import { canTurnOnSwitch, requireUser } from "@/lib/auth";
import { isClaimPending } from "@/lib/switch";
import { listRecipients } from "@/lib/vault";
import { listIdentities } from "@/lib/identities";
import { MAX_EMAILS, MAX_PHONES } from "@/lib/identity-rules";
import { phoneSignInAvailable } from "@/lib/messaging";

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const user = await requireUser();
  const [contacts, identities, sp] = await Promise.all([listRecipients(user.id), listIdentities(user), searchParams]);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title="Check-in & settings" />
      <Card>
        <h2 className="mb-4 text-lg font-semibold">🛡️ Release switch</h2>
        <SwitchForm
          enabled={user.switchEnabled}
          mode={user.switchMode}
          interval={user.checkInIntervalDays}
          grace={user.gracePeriodDays}
          contactCount={contacts.length}
          contactsWithoutLink={contacts.filter((c) => !c.claimLinkSentAt).length}
          claimPending={isClaimPending(user)}
          canTurnOn={canTurnOnSwitch(user)}
        />
      </Card>
      <SubscriptionCard user={user} portalUnavailable={sp.billing === "unavailable"} />
      <Card id="sign-in" className="scroll-mt-20">
        <h2 className="mb-1 text-lg font-semibold">🔑 Sign-in methods</h2>
        <p className="mb-4 text-sm text-stone-500">
          Your account isn&apos;t tied to one address: sign in with any of these. Keep at least two, so losing access to one inbox
          doesn&apos;t lock you out.
        </p>
        <SignInMethods
          methods={identities.map((i) => ({
            id: i.id,
            kind: i.kind,
            value: i.value,
            primary: i.kind === "email" && i.value === user.email,
            lastUsed: i.lastUsedAt ? fmt(i.lastUsedAt) : null,
          }))}
          phoneAvailable={phoneSignInAvailable()}
          maxEmails={MAX_EMAILS}
          maxPhones={MAX_PHONES}
          justAdded={sp.emailAdded === "1"}
        />
      </Card>
      <Card>
        <h2 className="mb-1 text-lg font-semibold">Your profile</h2>
        <p className="mb-4 text-sm text-stone-500">Signed in as {user.email}. Your contacts will see your name in the email we send them.</p>
        <NameForm defaultValue={user.name ?? ""} />
      </Card>
      <Card className="border-red-200">
        <h2 className="mb-4 text-lg font-semibold text-red-800">Delete account</h2>
        <DeleteAccountForm />
      </Card>
    </div>
  );
}
