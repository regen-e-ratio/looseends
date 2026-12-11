import Link from "next/link";
import { resendClaimLinkAction } from "@/app/actions/contacts";
import { SubmitButton } from "@/components/submit-button";
import { Alert, Badge, Card, LinkButton, PageHeader, formatDate } from "@/components/ui";
import { requireUser } from "@/lib/auth";
import { itemsVisibleTo, listItems, listRecipients } from "@/lib/vault";

export const metadata = { title: "Trusted contacts" };

export default async function ContactsPage({ searchParams }: PageProps<"/contacts">) {
  const user = await requireUser();
  const [contacts, items, sp] = await Promise.all([listRecipients(user.id), listItems(user.id), searchParams]);
  const claimMode = user.switchEnabled && user.switchMode === "claim";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Trusted contacts"
        description="The people who receive your information if you stop checking in. Each gets a private link to only what you shared with them."
        actions={<LinkButton href="/contacts/new">+ Add contact</LinkButton>}
      />
      {sp.saved && <Alert tone="success">Contact saved.</Alert>}
      {sp.notifyFailed && (
        <Alert tone="warning">
          {claimMode
            ? "The contact was saved, but we couldn't send them their link. Try “Resend link” later."
            : "The contact was saved, but we couldn't email them to say you added them. Nothing else depends on that email."}
        </Alert>
      )}
      {sp.resent && <Alert tone="success">A new link was emailed. Their previous link no longer works.</Alert>}
      {sp.busy && <Alert tone="warning">You&apos;ve made a lot of changes in the last hour. Please wait a little and try again.</Alert>}
      {sp.limited && (
        <Alert tone="warning">
          {sp.saved ? "The contact was saved, but you've reached today's email limit, so we didn't email them. " : "You've reached today's email limit. "}
          It resets at midnight UTC.
        </Alert>
      )}
      {claimMode && (
        <Alert tone="info">
          Claim mode is on: each contact has a personal link to request access if something happens to you. You&apos;ll have{" "}
          {user.gracePeriodDays} days to reject a request.
        </Alert>
      )}

      {contacts.length === 0 ? (
        <Card className="text-center">
          <p className="text-3xl">👥</p>
          <p className="mt-2 font-medium">No trusted contacts yet</p>
          <p className="mt-1 text-sm text-stone-600">Add the person (or people) who should be told what to take care of.</p>
          <LinkButton href="/contacts/new" className="mt-4">Add your first contact</LinkButton>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {contacts.map((c) => {
            const count = itemsVisibleTo(items, c.id).length;
            return (
              <Card key={c.id} className="flex min-w-0 flex-col">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate font-semibold">{c.name}</h2>
                    <p className="truncate text-sm text-stone-500">{c.email}</p>
                  </div>
                  {c.releasedAt ? (
                    <Badge tone="red">Released</Badge>
                  ) : user.claimRecipientId === c.id && user.switchStatus === "warning" ? (
                    <Badge tone="amber">Requested access</Badge>
                  ) : claimMode ? (
                    c.claimLinkSentAt ? <Badge tone="green">Link sent</Badge> : <Badge tone="amber">No link yet</Badge>
                  ) : c.notifiedAt ? (
                    <Badge tone="green">Notified</Badge>
                  ) : null}
                </div>
                <p className="mt-3 text-sm text-stone-600">
                  Will receive <strong>{count}</strong> item{count === 1 ? "" : "s"}
                  {c.personalMessage ? " and a personal message" : ""}.
                  {claimMode && c.claimLinkSentAt && <> Access link sent {formatDate(c.claimLinkSentAt)}.</>}
                </p>
                <div className="mt-4 flex gap-2 text-sm">
                  <Link href={`/contacts/${c.id}`} className="rounded-md border border-stone-300 px-3 py-1.5 font-medium hover:bg-stone-50">
                    Edit
                  </Link>
                  <Link href={`/preview/${c.id}`} className="rounded-md px-3 py-1.5 font-medium text-teal-800 hover:bg-teal-50">
                    Preview what they&apos;ll see
                  </Link>
                  {claimMode && (
                    <form action={resendClaimLinkAction} className="ml-auto">
                      <input type="hidden" name="id" value={c.id} />
                      <SubmitButton variant="ghost" className="px-3 py-1.5 text-stone-600" pendingText="Sending…">
                        Resend link
                      </SubmitButton>
                    </form>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
