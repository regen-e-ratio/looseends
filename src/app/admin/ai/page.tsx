import Link from "next/link";
import { desc, eq, ilike } from "drizzle-orm";
import { db, schema } from "@/db";
import { fmt, requireAdmin } from "@/lib/admin";
import { mcpResource, SCOPES } from "@/lib/oauth";
import { adminRevokeGrantAction } from "@/app/actions/admin";
import { Alert, Badge, Card, PageHeader } from "@/components/ui";
import { DataTable, Td } from "@/components/admin/table";
import { OpButton } from "@/components/admin/op-button";

export const dynamic = "force-dynamic";

const { oauthGrants, oauthClients, users, adminAudit } = schema;

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-lg bg-stone-900 px-4 py-3 text-xs text-stone-100">{children}</pre>;
}

export default async function AdminAi({ searchParams }: PageProps<"/admin/ai">) {
  await requireAdmin();
  const sp = await searchParams;
  const url = mcpResource();
  const grants = await db
    .select({ grant: oauthGrants, client: oauthClients, email: users.email })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .innerJoin(users, eq(users.id, oauthGrants.userId))
    .orderBy(desc(oauthGrants.createdAt))
    .limit(50);
  const calls = await db.select().from(adminAudit).where(ilike(adminAudit.action, "mcp.%")).orderBy(desc(adminAudit.at)).limit(30);

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI access"
        description="Let Claude read the back office for you, through an MCP server with sign-in. It can look things up and explain them; it can't change anything."
      />
      {sp.disconnected && <Alert tone="success">Disconnected. That app&apos;s access stopped immediately.</Alert>}

      <Card>
        <h2 className="mb-3 text-lg font-semibold">Connect</h2>
        <p className="mb-2 text-sm text-stone-600">The server address:</p>
        <Code>{url}</Code>
        <div className="mt-5 grid gap-6 lg:grid-cols-2">
          <div>
            <h3 className="font-medium">Claude Code</h3>
            <p className="mb-2 mt-1 text-sm text-stone-600">Add it once, then run /mcp in Claude Code and choose Authenticate:</p>
            <Code>{`claude mcp add --transport http looseends ${url}`}</Code>
          </div>
          <div>
            <h3 className="font-medium">Claude app (web, desktop, phone)</h3>
            <p className="mt-1 text-sm text-stone-600">
              Settings → Connectors → Add custom connector. Name it “Loose Ends”, paste the address, and click Connect. Once added on the web it also works on
              your phone.
            </p>
          </div>
        </div>
        <p className="mt-5 text-sm text-stone-600">
          Either way you&apos;re sent to this site to sign in and approve. Only back-office admins can approve, and an app gets:{" "}
          <strong>{Object.values(SCOPES).join("; ")}</strong>. No changes, no deletions, no vault contents. Every call is recorded below and in the audit log.
        </p>
      </Card>

      <Card>
        <h2 className="mb-3 text-lg font-semibold">Connected apps</h2>
        <DataTable head={["App", "Admin", "Returns to", "Connected", "Last used", "Status", ""]} empty={grants.length === 0}>
          {grants.map(({ grant: g, client: c, email }) => (
            <tr key={g.id}>
              <Td>
                {c.name}
                <div className="font-mono text-xs text-stone-400">{c.kind === "cimd" ? c.id : c.id.slice(0, 14) + "…"}</div>
              </Td>
              <Td>{email}</Td>
              <Td>{new URL(g.redirectUri).host}</Td>
              <Td className="whitespace-nowrap">{fmt(g.createdAt)}</Td>
              <Td className="whitespace-nowrap">{fmt(g.lastUsedAt)}</Td>
              <Td>
                {g.revokedAt ? (
                  <span title={g.revokedReason ?? undefined}>
                    <Badge tone="red">disconnected</Badge>
                    <div className="mt-1 text-xs text-stone-500">{g.revokedReason}</div>
                  </span>
                ) : (
                  <Badge tone="green">connected</Badge>
                )}
              </Td>
              <Td>
                {!g.revokedAt && (
                  <OpButton action={adminRevokeGrantAction} fields={{ grantId: g.id }} variant="danger" confirm={`Disconnect ${c.name}? Its access stops immediately.`}>
                    Disconnect
                  </OpButton>
                )}
              </Td>
            </tr>
          ))}
        </DataTable>
      </Card>

      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Recent AI activity</h2>
          <Link href="/admin/audit?q=mcp." className="text-sm text-teal-700 hover:underline">
            All of it in the audit log →
          </Link>
        </div>
        <DataTable head={["When", "Admin", "Tool", "Arguments"]} empty={calls.length === 0}>
          {calls.map((a) => {
            const d = (a.details ?? {}) as { app?: string; args?: unknown; failed?: boolean };
            return (
              <tr key={a.id}>
                <Td className="whitespace-nowrap">{fmt(a.at)}</Td>
                <Td>{a.adminEmail}</Td>
                <Td mono>
                  {a.action.replace(/^mcp\./, "")}
                  {d.failed && <span className="ml-1 text-red-700">(failed)</span>}
                  {d.app && <div className="font-sans text-xs text-stone-400">{d.app}</div>}
                </Td>
                <Td>
                  <code className="break-all text-xs text-stone-600">{d.args ? JSON.stringify(d.args) : ""}</code>
                </Td>
              </tr>
            );
          })}
        </DataTable>
      </Card>
    </div>
  );
}
