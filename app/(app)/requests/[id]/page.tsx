import { notFound as nf, redirect } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { getSession } from "@/lib/session";
import { getReimbursementDetail } from "@/lib/services/reimbursements";
import { can, satisfiesActorConstraints } from "@/lib/authz";
import { REIMBURSEMENT_TRANSITIONS } from "@/lib/state-machines/reimbursement";
import { Amount, Card, FlagChip, PageTitle, StateChip } from "@/components/ui";
import { TransitionActions } from "@/components/transitions";
import { Timeline } from "@/components/timeline";
import { CommentThread } from "@/components/comments";
import { RaiseConcern } from "@/components/raise-flag";
import { AddDocuments, RemoveDocument } from "@/components/add-documents";

export default async function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getSession();
  if (!user) redirect("/sign-in");

  const req = await getReimbursementDetail(user, id).catch(() => null);
  if (!req) nf();

  const resource = {
    festId: user.festId, departmentId: req.departmentId,
    targetDepartmentId: req.departmentId, submitterId: req.submitterId,
    submitterRole: req.submitter.role, status: req.status,
  };

  /** The same table the API validates against, filtered by role and actor constraints. */
  const actions = REIMBURSEMENT_TRANSITIONS
    .filter((t) => t.from === req.status)
    .filter((t) => t.roles.includes(user.role))
    .filter((t) => satisfiesActorConstraints(t.actor, user, resource))
    .filter((t) => {
      if (t.action === "ENDORSE") return can(user, "reimbursement.endorse", resource);
      if (t.action === "APPROVE") return can(user, "reimbursement.approve", resource);
      if (t.action === "RECORD_PAYMENT") return can(user, "reimbursement.recordPayment", resource);
      if (t.action === "HOLD") return can(user, "reimbursement.hold", resource);
      return true;
    })
    .map((t) => ({ action: t.action, requires: [...(t.requires ?? [])] }));

  const openFlags = req.flags.filter((f) => f.status === "OPEN");
  // Linked through the API rather than to a signed URL minted here: the signature
  // is short-lived, and a page left open for twenty minutes would hand the reader a
  // dead link to a file that is perfectly fine. See `attachments/[id]/url`.
  const files = req.attachments
    .filter((a) => a.storageKey && a.storageKey !== "pending")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const canAddDocuments = can(user, "reimbursement.document.add", resource);
  // Anything not from the claimant was filed later by Finance, and says so.
  const toLink = (fallback: string) => (a: (typeof files)[number]) => ({
    id: a.id, name: a.fileName ?? fallback,
    addedLater: a.uploadedBy !== req.submitterId,
    removable: canAddDocuments && a.uploadedBy === user.id,
  });
  const receipts = files.filter((a) => a.purpose !== "CLAIM_PAYMENT_PROOF").map(toLink("receipt"));
  const paymentProofs = files.filter((a) => a.purpose === "CLAIM_PAYMENT_PROOF").map(toLink("payment proof"));

  return (
    <div className="max-w-3xl">
      <PageTitle
        action={
          <div className="flex flex-wrap items-center gap-2">
            <RaiseConcern
              entityType="REIMBURSEMENT"
              entityId={req.id}
              allowed={can(user, "flag.raise", { festId: user.festId, departmentId: user.departmentId })}
            />
            <StateChip state={req.status} />
          </div>
        }
      >
        <span className="tnum">{req.humanId}</span>
      </PageTitle>

      <Card>
        <p className="text-lg">{req.description}</p>
        <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
          <Row label="Amount"><Amount paise={req.amountPaise} /></Row>
          <Row label="Transaction date"><span className="tnum">{req.transactionOn}</span></Row>
          <Row label="Submitted by">{req.submitter.name}</Row>
          <Row label="Waiting on">{req.waiting_on}</Row>
          <Row label="Pay to">{req.payeeName}</Row>
          <Row label="Payee UPI"><span className="tnum">{req.payeeUpiId}</span></Row>
          {req.merchant && <Row label="Merchant">{req.merchant}</Row>}
          {req.paymentReference && <Row label="Payment reference"><span className="tnum">{req.paymentReference}</span></Row>}
          {req.lastReason && <Row label="Latest reason">{req.lastReason}</Row>}
        </dl>
      </Card>

      {openFlags.length > 0 && (
        <Card className="mt-4">
          <h2 className="font-display flex items-center gap-2 text-sm">
            <AlertTriangle size={15} aria-hidden style={{ color: "var(--flag-high-fg)" }} />
            {openFlags.length} open flag{openFlags.length === 1 ? "" : "s"}
          </h2>
          <ul className="mt-3 space-y-2">
            {openFlags.map((f) => (
              <li key={f.id} className="flex flex-wrap items-start gap-2 text-sm">
                <FlagChip severity={f.severity}>{f.rule}</FlagChip>
                <span className="text-text-soft">{f.explanation}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-text-muted">
            Flags are advisory. Approving over an open High flag needs an acknowledgement note.
          </p>
        </Card>
      )}

      {(receipts.length > 0 || canAddDocuments) && (
        <Card className="mt-4">
          <h2 className="font-display text-sm">Receipts</h2>
          {receipts.length > 0
            ? <FileLinks files={receipts} />
            : <p className="mt-2 text-sm text-text-soft">No bill was attached to this claim.</p>}
          <p className="mt-2 text-xs text-text-muted">
            Receipts are kept for the life of the fest. Each open is checked and logged.
          </p>
          {canAddDocuments && (
            <AddDocuments
              endpoint={`/api/v1/reimbursements/${req.id}/documents`}
              kinds={[
                { value: "RECEIPT", label: "Bill or receipt" },
                { value: "INVOICE", label: "Invoice" },
                { value: "CLAIM_PAYMENT_PROOF", label: "Proof of payment (UPI screenshot, card slip)" },
              ]}
              hint="A bill or payment screenshot the claimant sent afterwards. It is filed under your name."
            />
          )}
        </Card>
      )}

      {paymentProofs.length > 0 && (
        <Card className="mt-4">
          <h2 className="font-display text-sm">Proof of payment</h2>
          <FileLinks files={paymentProofs} />
          <p className="mt-2 text-xs text-text-muted">
            What shows the claimant paid — a UPI screenshot, card slip or statement.
          </p>
        </Card>
      )}

      {actions.length > 0 && (
        <Card className="mt-4">
          <h2 className="font-display text-sm">Actions</h2>
          <TransitionActions
            endpoint={`/api/v1/reimbursements/${req.id}/transitions`}
            actions={actions}
            extraFields={openFlags.some((f) => f.severity === "HIGH") ? { APPROVE: ["approval_note"] } : {}}
          />
        </Card>
      )}

      <Timeline events={req.timeline} />

      <CommentThread entityType="REIMBURSEMENT" entityId={req.id} comments={req.comments} />
    </div>
  );
}

function FileLinks({ files }: {
  files: { id: string; name: string; addedLater?: boolean; removable?: boolean }[];
}) {
  return (
    <ul className="mt-2 space-y-1 text-sm">
      {files.map((f) => (
        <li key={f.id} className="flex flex-wrap items-center gap-x-2">
          <a
            href={`/api/v1/attachments/${f.id}/url?redirect=1`}
            target="_blank"
            rel="noreferrer"
            style={{ color: "var(--yg-accent)" }}
          >
            {f.name}
          </a>
          {f.addedLater && <span className="text-xs text-text-muted">added by Finance</span>}
          {f.removable && <RemoveDocument id={f.id} name={f.name} from="this claim" />}
        </li>
      ))}
    </ul>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}


