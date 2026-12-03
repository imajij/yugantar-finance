import { z } from "zod";
import { parseBody, route } from "@/lib/api";
import { addReimbursementDocuments, REIMBURSEMENT_DOCUMENT_KINDS } from "@/lib/services/documents";

const schema = z.object({
  attachment_ids: z.array(z.uuid()).min(1).max(10),
  kind: z.enum(REIMBURSEMENT_DOCUMENT_KINDS),
});

/** 7.2 — Finance files a bill or payment proof on a submitted claim. `can` is checked in the service. */
export const POST = route<{ id: string }>(async ({ user, params, request }) => {
  const b = await parseBody(request, schema);
  return addReimbursementDocuments(user, params.id, { attachmentIds: b.attachment_ids, kind: b.kind });
});
