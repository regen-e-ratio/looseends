import Link from "next/link";
import type { ReactNode } from "react";
import { getAudience } from "@/marketing";
import { checkoutSettings } from "@/lib/billing";
import { appUrl } from "@/lib/config";
import { RULES, formatMoney, trackingLink } from "@/lib/marketing-rules";
import { Alert, Card, LinkButton, PageHeader } from "@/components/ui";
import { DataTable, Td } from "@/components/admin/table";
import { requireAdmin } from "@/lib/admin";

export const dynamic = "force-dynamic";

const A = ({ href, children }: { href: string; children: ReactNode }) =>
  href.startsWith("/") ? (
    <Link href={href} className="font-medium text-teal-700 hover:underline">
      {children}
    </Link>
  ) : (
    <a href={href} target="_blank" rel="noreferrer" className="font-medium text-teal-700 hover:underline">
      {children}
    </a>
  );
const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[0.85em]">{children}</code>;

function Step({ n, id, title, time, children }: { n: number; id: string; title: string; time?: string; children: ReactNode }) {
  return (
    <Card id={id} className="scroll-mt-6">
      <div className="mb-3 flex items-baseline gap-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-700 text-sm font-semibold text-white">{n}</span>
        <h2 className="text-lg font-semibold">{title}</h2>
        {time && <span className="ml-auto text-xs text-stone-500">{time}</span>}
      </div>
      <div className="space-y-3 text-sm leading-relaxed text-stone-700 [&_li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">{children}</div>
    </Card>
  );
}

const STEPS = [
  ["goal", "Decide the goal and the budget"],
  ["landing", "Pick the landing page and designs"],
  ["register", "Register the campaign here"],
  ["ads", "Add one ad per placement and copy its link"],
  ["platforms", "Create the ads on each platform"],
  ["launch", "Check everything before launch"],
  ["weekly", "Every week: enter spend, read the results"],
  ["decide", "Decide what to keep, change or stop"],
  ["finish", "Finish and write down what you learned"],
] as const;

export default async function MarketingGuide() {
  await requireAdmin();
  const investors = getAudience("investors");
  const payments = checkoutSettings()?.environment;
  const example = trackingLink(appUrl(), { audience: "investors", variant: "b", source: "reddit", campaign: "2026-12-investors-test", content: "reddit-b-personalfinance" });
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link href="/admin/marketing" className="text-sm text-stone-500 hover:underline">
        ← Marketing
      </Link>
      <PageHeader
        title="How to run a campaign"
        description="Everything from choosing a budget to reading the results, in order. About two hours to set up, then twenty minutes a week."
        actions={<LinkButton href="/admin/marketing/new">New campaign</LinkButton>}
      />

      {payments !== "production" && (
        <Alert tone="warning">
          Payments aren&apos;t live yet, so nobody can subscribe. You can still run a campaign and judge it on sign-ups and activation, but finish
          the Paddle setup (SETUP.md, step 7) before spending most of the budget.
        </Alert>
      )}

      <Card>
        <h2 className="mb-2 font-semibold">How it works, in one paragraph</h2>
        <p className="text-sm leading-relaxed text-stone-700">
          Every ad links to one of our landing pages with a <strong>tracking link</strong>: the page address plus a few labels (
          <Code>utm_…</Code>) saying which platform, campaign and ad it is. The landing page counts the visit (anonymously), and when that
          visitor signs up, the labels are saved with their account. The back office then follows them: did they finish setup, add something to
          their vault and a trusted contact (<strong>activated</strong>), and subscribe? You type in what each ad cost, and every table shows
          the cost per step. The back office generates the tracking links for you: never type one by hand.
        </p>
      </Card>

      <Card>
        <h2 className="mb-2 font-semibold">Words used on these pages</h2>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
          {[
            ["Visit", "Someone opened a landing page. Counted once per browser tab, without cookies. Fewer than the platform's \"clicks\": some people leave before the page loads, and bots are not counted."],
            ["Sign-up", "Created an account through a campaign link."],
            ["Finished setup", "Went through the first-time setup."],
            ["Activated", "Added at least one item to the vault and one trusted contact. The best early sign that someone will pay."],
            ["Subscribed", "Started a paid subscription (at any time since signing up)."],
            ["Per activated", "Money spent ÷ activated users. The number to judge campaigns by."],
            ["Tracking name", "The campaign's utm_campaign value, e.g. 2026-12-investors-test. Shared by all its ads."],
            ["Ad name", "An ad's utm_content value, e.g. reddit-b-personalfinance. Different for every ad."],
          ].map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-medium text-stone-900">{k}</dt>
              <dd className="text-stone-700">{v}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card>
        <h2 className="mb-2 font-semibold">Steps</h2>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          {STEPS.map(([id, title]) => (
            <li key={id}>
              <a href={`#${id}`} className="text-teal-700 hover:underline">
                {title}
              </a>
            </li>
          ))}
        </ol>
      </Card>

      <Step n={1} id="goal" title={STEPS[0][1]} time="15 minutes">
        <p>Write down, before spending anything, what you want to learn and what would count as success. A first test usually asks: which platform and which message bring people who actually use the product, and at what cost?</p>
        <ul>
          <li>
            <strong>Target:</strong> a cost per activated user you can live with. With a {formatMoney(3900)} yearly plan, under {formatMoney(2500)} per activated user is a good first result.
          </li>
          <li>
            <strong>Budget:</strong> enough for about {formatMoney(15000)}–{formatMoney(25000)} per platform for the first two weeks; less than that and the numbers are mostly luck.
          </li>
          <li>
            <strong>Shape:</strong> spend about 60% testing several platforms and designs for two weeks, then move the rest to what worked. Keep 5% spare.
          </li>
        </ul>
        <p className="text-stone-500">Example ($1,000): Reddit $250, Google Search $200, Meta $150 in weeks 1–2; $350 to the winners in weeks 3–4; $50 spare.</p>
      </Step>

      <Step n={2} id="landing" title={STEPS[1][1]} time="10 minutes">
        <p>
          Ads point to an audience&apos;s landing page, not the homepage. Each audience has several designs, so you can test which message works.
          Open them and choose two or three to test:
        </p>
        <ul>
          {(investors?.variants ?? []).map((v) => (
            <li key={v.id}>
              <A href={`/for/investors/${v.id}`}>/for/investors/{v.id}</A>: {v.name}. <span className="text-stone-500">{v.concept}</span>
            </li>
          ))}
        </ul>
        <p>
          All audiences and designs are in <Code>src/marketing/ads</Code>. A new design is a developer task: a new file there, listed in its index.
        </p>
      </Step>

      <Step n={3} id="register" title={STEPS[2][1]} time="5 minutes">
        <p>
          <A href="/admin/marketing/new">Marketing → New campaign</A>. Fill in a name, the landing page, the dates and the total budget. The
          tracking name follows <Code>year-month-audience-purpose</Code>, e.g. <Code>2026-12-investors-test</Code>: lowercase, no spaces.
        </p>
        <p>Don&apos;t change the tracking name once ads are live: links already in ads would stop matching the campaign.</p>
      </Step>

      <Step n={4} id="ads" title={STEPS[3][1]} time="10 minutes">
        <p>
          On the campaign page, under <strong>Add an ad</strong>, add one row for every ad you will create: one per platform and design (and per
          community or keyword group if you want them compared). The form suggests the ad name; the link appears below it.
        </p>
        <p>A finished link looks like this:</p>
        <p className="break-all rounded-lg bg-stone-50 p-3 font-mono text-xs">{example}</p>
        <p>
          Use <strong>Copy link</strong> in the ads table and paste it as the ad&apos;s destination (website) URL in the ad platform. One link per
          ad: if two ads share a link, their results can&apos;t be told apart.
        </p>
      </Step>

      <Step n={5} id="platforms" title={STEPS[4][1]} time="1–2 hours the first time">
        <p>Each platform needs an advertiser account with a payment card. The first ads go through a review that can take a day.</p>
        <DataTable head={["", "Reddit", "Google Search", "Meta (Facebook, Instagram)"]}>
          {[
            ["Sign up", <A key="r" href="https://ads.reddit.com">ads.reddit.com</A>, <A key="g" href="https://ads.google.com">ads.google.com</A>, <A key="m" href="https://adsmanager.facebook.com">Meta Ads Manager</A>],
            ["Objective", "Traffic (clicks)", "Search campaign, goal: website traffic", "Traffic, link clicks"],
            ["Targeting", "Communities: r/personalfinance, r/Bogleheads, r/ETFs, r/FIRE, r/eupersonalfinance, plus your country's", "Phrase match: \"what happens to my investments when I die\", \"digital estate planning\", \"estate planning checklist\"", "Ages 28–50; interests: investing, exchange-traded funds, online brokers"],
            ["Watch out", "Readers are sceptical and can comment: plain, factual copy", "Turn off the Display network and search partners", "Avoid US targeting for now: financial ads there have restricted targeting"],
            ["Daily budget", "≈ $18 for two weeks", "≈ $14 for two weeks", "≈ $11 for two weeks"],
          ].map(([k, ...cols], i) => (
            <tr key={i}>
              <Td className="font-medium">{k}</Td>
              {cols.map((c, j) => (
                <Td key={j} className="min-w-44 text-xs">
                  {c}
                </Td>
              ))}
            </tr>
          ))}
        </DataTable>
        <p>
          In every ad, the destination URL is the ad&apos;s tracking link from step 4. Write each ad&apos;s headline and targeting in its
          description on the campaign page, so the results can be read later without opening the platform.
        </p>
      </Step>

      <Step n={6} id="launch" title={STEPS[5][1]} time="10 minutes">
        <ol>
          <li>Open each ad&apos;s link in a private window: the right design loads.</li>
          <li>
            Reload <A href="/admin/marketing">Marketing</A>: within a minute the campaign shows the visits (one per link).
          </li>
          <li>Check the platform&apos;s preview uses the same link (some platforms add their own labels at the end; that&apos;s fine).</li>
          <li>
            If you sign up yourself as a test, that sign-up counts in the campaign: delete the test account afterwards from its page in{" "}
            <A href="/admin/users">Users</A>.
          </li>
          <li>Set each platform&apos;s daily budget and end date, so nothing overspends if you forget.</li>
        </ol>
      </Step>

      <Step n={7} id="weekly" title={STEPS[6][1]} time="20 minutes a week">
        <ol>
          <li>In each ad platform, read what each ad spent since the last entry.</li>
          <li>
            On the campaign page, under <strong>Spend</strong>, add one entry per ad (or one per platform if per-ad numbers aren&apos;t
            available) with the last day it covers.
          </li>
          <li>Read <strong>Results by ad</strong>: the last column says what to do, following the rules in step 8.</li>
          <li>Pause or change ads in the platform, then mark them paused on the campaign page.</li>
        </ol>
        <p>
          The daily email to admins also includes a line on yesterday&apos;s campaign sign-ups. With the AI connector (
          <A href="/admin/ai">AI access</A>), you can ask Claude: &quot;compare the ads in campaign 2026-12-investors-test and tell me what to
          pause&quot;.
        </p>
      </Step>

      <Step n={8} id="decide" title={STEPS[7][1]}>
        <p>Judge by cost per activated user, never by cost per click: cheap clicks from people who never set anything up are worthless.</p>
        <DataTable head={["When", "Do this"]}>
          {[
            [`An ad has spent ${formatMoney(RULES.pauseAfterCents)} with no sign-ups`, "Pause it."],
            [`An ad has ${RULES.minVisits}+ visits but under ${RULES.minSignupRate * 100}% sign up`, "The landing page isn't convincing: point the ad at another design (add a new ad row for it)."],
            [`${RULES.minSignups}+ sign-ups but under a third activate`, "The people are curious, not committed: tighten the targeting."],
            ["After two weeks, a platform costs over twice as much per activated user as the best one", "Stop it and move its budget."],
            ["An ad is clearly best after two weeks", "Give it most of the remaining budget."],
          ].map(([w, d]) => (
            <tr key={w}>
              <Td>{w}</Td>
              <Td>{d}</Td>
            </tr>
          ))}
        </DataTable>
        <p className="text-stone-500">
          Small numbers move a lot: one sign-up more or less can change a cost by half. Prefer decisions backed by at least a few sign-ups.
        </p>
      </Step>

      <Step n={9} id="finish" title={STEPS[8][1]}>
        <ul>
          <li>Stop the ads in each platform on the end date and enter the last spend.</li>
          <li>Keep looking for a month: people subscribe weeks after signing up, and the campaign keeps counting them.</li>
          <li>
            Write in the campaign&apos;s notes (Edit) what worked, what didn&apos;t and the final cost per activated user: the next campaign
            starts from there.
          </li>
        </ul>
      </Step>

      <Card>
        <h2 className="mb-2 font-semibold">When something looks wrong</h2>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-stone-700">
          <li>
            <strong>The platform says 100 clicks, we show 70 visits.</strong> Normal: clicks include people who left before the page loaded,
            repeated clicks and bots.
          </li>
          <li>
            <strong>No visits at all.</strong> Open the ad&apos;s link yourself: if the visit appears, the ad uses a different link. Compare it
            with the one in the ads table.
          </li>
          <li>
            <strong>A row says &quot;not registered&quot;</strong>, or Marketing lists an unregistered campaign name: a link was typed by hand or
            edited. Add an ad with exactly that name, or fix the link in the ad.
          </li>
          <li>
            <strong>Fewer sign-ups than expected.</strong> Someone who clicks on a phone and signs up later on a laptop counts as &quot;direct&quot;.
            The campaign page shows how many direct sign-ups happened during the campaign.
          </li>
        </ul>
      </Card>

      <Card className="text-sm text-stone-600">
        <strong className="text-stone-800">Privacy.</strong> Visits are anonymous daily counts: no cookies, no IP addresses, nothing that
        identifies a visitor. For people who sign up, we keep the landing page and the link labels they arrived with, as the privacy notice
        says. We don&apos;t install the platforms&apos; tracking pixels.
      </Card>
    </div>
  );
}
