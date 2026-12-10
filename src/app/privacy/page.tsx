import type { Metadata } from "next";
import { LegalPage, Operator } from "@/components/legal-page";
import { OPERATOR, SUPPORT_EMAIL } from "@/lib/config";

export const metadata: Metadata = { title: "Privacy notice", robots: { index: true, follow: true } };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy notice">
      <p>
        Loose Ends holds some of the most private information you have, so we collect as little as we can and never sell or
        share it for advertising. This notice explains what we collect, why, and your rights. <Operator /> We are the
        controller of your personal data.
      </p>
      {OPERATOR.ukRepresentative && (
        <p>
          Our representative in the United Kingdom, for questions about your data under UK data protection law, is{" "}
          {OPERATOR.ukRepresentative}.
        </p>
      )}

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Your account:</strong> your email address, any other email addresses or phone numbers you add to sign in with,
          your name if you give it, and your settings (check-in schedule, release mode, and when you last checked in).
        </li>
        <li>
          <strong>Your vault:</strong> what you write about your accounts, subscriptions, wishes and messages. It is encrypted
          before it is stored.
        </li>
        <li>
          <strong>Your trusted contacts:</strong> their names and email addresses, and any personal message you write to them
          (encrypted).
        </li>
        <li>
          <strong>Subscription:</strong> your subscription status, Paddle&apos;s customer and subscription IDs, and the
          subscription updates Paddle sends us. We never see or store your card details: Paddle does.
        </li>
        <li>
          <strong>Security data:</strong> sign-in links and codes (only a one-way hash of each code), session records, when each
          sign-in method was last used, and a one-way hash of your IP address used to stop abuse (we never store the IP address
          itself).
        </li>
        <li>
          <strong>Emails we send:</strong> a copy of each email we send to you or your contacts, with the private links
          removed, so we can answer questions about it.
        </li>
        <li>
          <strong>How you found us:</strong> the page or ad campaign you signed up from.
        </li>
        <li>
          <strong>Usage statistics:</strong> anonymous page-view counts, without cookies. Private links are removed from what we
          measure.
        </li>
        <li>
          <strong>Diagnostics:</strong> when something goes wrong, a record of the error (the page, what failed, and which account
          was signed in), plus page-speed measurements. Email addresses, private links and IP addresses are removed first. We keep
          this on our own database, not with a third party.
        </li>
      </ul>

      <h2>Why we use it</h2>
      <ul>
        <li>To provide the service you subscribed to: storing your vault, sending reminders, and releasing it as you chose (our contract with you).</li>
        <li>To keep the service secure and prevent abuse, and to understand which pages and campaigns work (our legitimate interests).</li>
        <li>To keep records the law requires, such as tax records, which Paddle keeps as merchant of record (legal obligation).</li>
        <li>To email you about your subscription, such as the reminder before each yearly renewal (our contract with you, and legal obligation).</li>
        <li>To tell every address on your account when a sign-in method is added or removed, so a change you didn&apos;t make is noticed (our contract with you, and our legitimate interest in keeping accounts secure).</li>
      </ul>
      <p>We don&apos;t send marketing emails, and we don&apos;t use your data for automated decisions about you or for profiling.</p>

      <h2>If someone added you as a trusted contact</h2>
      <p>
        A Loose Ends user gave us your name and email address so that information they wrote for you reaches you if something
        happens to them. We use them only to contact you about that: to let you know they added you (if they chose to), to send
        your personal link in claim mode, and to deliver what they shared with you. We rely on the user&apos;s and our legitimate
        interest in delivering what was entrusted to us. We never use your address for anything else, never market to you, and
        delete it when the user removes you or deletes their account (copies of the emails we sent you are kept for 180 days, as
        described below).
      </p>
      <p>
        You have the same rights as our users: to know what we hold about you, to have it corrected or deleted, and to object.
        Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>; if you object, we stop contacting you and tell the user,
        so they can choose someone else.
      </p>

      <h2>Who processes your data for us</h2>
      <ul>
        <li><strong>Vercel</strong>: hosting and anonymous usage statistics.</li>
        <li><strong>Neon</strong>: our database.</li>
        <li><strong>Resend</strong>: sending email.</li>
        <li>
          <strong>Meta</strong> (WhatsApp), only if you add a phone number: sending your sign-in codes. WhatsApp receives your
          phone number and the code, nothing else.
        </li>
        <li>
          <strong>Anthropic</strong> (Claude): an AI assistant we use, read-only, to help run the service and answer
          support questions. It can see account details (such as your email address and subscription status) but never
          the contents of your vault or your messages, which stay encrypted.
        </li>
        <li>
          <strong>Paddle</strong>: payments, as our merchant of record. Paddle handles your payment details under its own
          privacy notice.
        </li>
      </ul>
      <p>
        Some of these companies are based in the United States. Where your data leaves the European Economic Area, it is
        protected by the European Commission&apos;s standard contractual clauses or the EU–US Data Privacy Framework.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your data while you have an account. When you delete your account, your vault, contacts and account data are
        deleted immediately, and disappear from database backups within 30 days. A sign-in method you remove is deleted at once.
        Sign-in links and codes and abuse counters are deleted within a few days, diagnostics after 14 days (error records after 90), and copies of the emails we sent after 180 days. Paddle keeps payment records for as long as tax law requires.
      </p>

      <h2>Cookies</h2>
      <p>
        We use one essential cookie to keep you signed in. We use no advertising or tracking cookies, and no advertising pixels.
        Our landing pages keep a temporary marker in your browser tab (session storage, deleted when you close the tab) so that a
        visit is counted only once; it is never sent to us and identifies nobody.
      </p>

      <h2>Security</h2>
      <p>
        Your vault and personal messages are encrypted with AES-256 before they are stored. Each contact can only open what you
        shared with them, through a private link. We never ask for passwords, PINs or seed phrases.
      </p>

      <h2>If something goes wrong</h2>
      <p>
        If your personal data is ever exposed in a security incident, we tell the data protection authority within 72 hours where
        the law requires it, and we tell you without delay if it puts you at risk.
      </p>

      <h2>Your rights</h2>
      <p>
        You can see, correct or delete your data at any time in the app. You can also ask us for a copy of your data, ask us to
        restrict or stop how we use it, or object, by emailing <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>. We
        reply within one month.
      </p>
      <ul>
        <li>
          <strong>In the EU:</strong> you can complain to the data protection authority where you live. Ours is the Portuguese
          Comissão Nacional de Proteção de Dados (<a href="https://www.cnpd.pt">cnpd.pt</a>).
        </li>
        <li>
          <strong>In the UK:</strong> you can complain to the Information Commissioner&apos;s Office (
          <a href="https://ico.org.uk">ico.org.uk</a>).
        </li>
        <li>
          <strong>In the US:</strong> we do not sell or share your personal information, or use it for targeted advertising.
          Wherever you live, you can use the rights above by emailing us, and we won&apos;t treat you differently for doing so.
        </li>
      </ul>
    </LegalPage>
  );
}
