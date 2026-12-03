import Link from "next/link";
import { Camera, Receipt, Sheet } from "lucide-react";
import { redirect } from "next/navigation";
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { Plus } from "lucide-react";
import { db } from "@/db";
import { departments, lineItems, reimbursementRequests, users } from "@/db/schema";
import { getSession } from "@/lib/session";
import { canFestWide } from "@/lib/authz";
import { Amount, buttonClass, buttonStyle, Empty, FlagChip, PageTitle, StateChip } from "@/components/ui";
import { waitingOn } from "@/lib/services/reimbursements";
import type { ReimbursementState } from "@/lib/state-machines/reimbursement";

/** Kept out of the JSX so the download reads as one thing in one place. */
const EXCEL_HREF = "/api/v1/exports/reimbursements?format=xlsx";

/**
 * The views of this list, chiefly for Management: what is approved and still has to
 * be paid. One state each, so the Excel download can carry the same filter — the
 * export takes a single `status`.
 *
 * "Pending payment" is APPROVED only. A claim ON_HOLD is unpaid too, but it is
 * waiting on Finance to resolve the hold, not on anybody to pay it, so it has its own.
 */
const FILTERS: { key: string; label: string; status: ReimbursementState; empty: string }[] = [
  { key: "pending-payment", label: "Pending payment", status: "APPROVED", empty: "Nothing is waiting to be paid." },
  { key: "on-hold", label: "On hold", status: "ON_HOLD", empty: "Nothing is on hold." },
  { key: "paid", label: "Paid", status: "PAID", empty: "Nothing has been paid yet." },
];

/**
 * One page of the list. It used to stop at a hundred with nothing to say so, and
 * once a fest had more claims than that the oldest simply vanished from the screen.
 */
const PAGE_SIZE = 50;

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string; page?: string; q?: string }>;
}) {
  const user = await getSession();
  if (!user) redirect("/sign-in");

  const { filter: requested, page: pageParam, q: rawQuery } = await searchParams;
  const filter = FILTERS.find((f) => f.key === requested);
  const query = (rawQuery ?? "").trim().slice(0, 80);
  const pageNo = Math.max(1, Math.floor(Number(pageParam) || 1));

  const seesAll = canFestWide(user, "reimbursement.view");
  const scope = seesAll ? undefined
    : user.role === "DEPT_HOD" ? eq(reimbursementRequests.departmentId, user.departmentId)
    : eq(reimbursementRequests.submitterId, user.id);

  const where = and(
    eq(reimbursementRequests.festId, user.festId),
    isNull(reimbursementRequests.deletedAt),
    scope,
    filter ? inArray(reimbursementRequests.status, [filter.status]) : undefined,
    // Find a claim by its number, what it was for, who claimed it or who is paid.
    query ? or(
      ilike(reimbursementRequests.humanId, `%${escapeLike(query)}%`),
      ilike(reimbursementRequests.description, `%${escapeLike(query)}%`),
      ilike(reimbursementRequests.payeeName, `%${escapeLike(query)}%`),
      ilike(users.name, `%${escapeLike(query)}%`),
    ) : undefined,
  );

  const [rows, [totals]] = await Promise.all([db
    .select({
      id: reimbursementRequests.id,
      humanId: reimbursementRequests.humanId,
      status: reimbursementRequests.status,
      amountPaise: reimbursementRequests.amountPaise,
      description: reimbursementRequests.description,
      transactionOn: reimbursementRequests.transactionOn,
      submitter: users.name,
      submitterRole: users.role,
      department: departments.name,
      lineItem: lineItems.name,
      flagCount: sql<number>`(select count(*) from flags
        where flags.entity_type = 'REIMBURSEMENT' and flags.entity_id = ${reimbursementRequests.id}
          and flags.status = 'OPEN')`.mapWith(Number),
      highFlags: sql<number>`(select count(*) from flags
        where flags.entity_type = 'REIMBURSEMENT' and flags.entity_id = ${reimbursementRequests.id}
          and flags.status = 'OPEN' and flags.severity = 'HIGH')`.mapWith(Number),
      // Age comes from the database so rendering stays pure and the clock is the server's.
      ageDays: sql<number>`floor(extract(epoch from now() - ${reimbursementRequests.createdAt}) / 86400)`.mapWith(Number),
    })
    .from(reimbursementRequests)
    .innerJoin(users, eq(users.id, reimbursementRequests.submitterId))
    .innerJoin(departments, eq(departments.id, reimbursementRequests.departmentId))
    .innerJoin(lineItems, eq(lineItems.id, reimbursementRequests.lineItemId))
    .where(where)
    .orderBy(desc(reimbursementRequests.createdAt), desc(reimbursementRequests.id))
    .limit(PAGE_SIZE)
    .offset((pageNo - 1) * PAGE_SIZE),
    // Counted in SQL over the whole filter, not summed from the rows above: the list
    // stops at a hundred, and a total that quietly stops with it would be wrong.
    db.select({
      count: sql<number>`count(*)`.mapWith(Number),
      paise: sql<number>`coalesce(sum(${reimbursementRequests.amountPaise}), 0)`.mapWith(Number),
    }).from(reimbursementRequests)
      .innerJoin(users, eq(users.id, reimbursementRequests.submitterId))
      .where(where),
  ]);

  const pages = Math.max(1, Math.ceil(totals.count / PAGE_SIZE));
  const first = (pageNo - 1) * PAGE_SIZE + 1;
  const hrefFor = (n: number) => {
    const p = new URLSearchParams();
    if (filter) p.set("filter", filter.key);
    if (query) p.set("q", query);
    if (n > 1) p.set("page", String(n));
    const qs = p.toString();
    return qs ? `/requests?${qs}` : "/requests";
  };

  const excelHref = filter ? `${EXCEL_HREF}&status=${filter.status}` : EXCEL_HREF;

  return (
    <>
      <PageTitle
        action={
          <div className="flex items-center gap-2">
            {/*
              Whatever this screen is showing you, as a spreadsheet. The file is
              scoped by the same rule the list is (`reimbursementScope`), so it is
              never a way to take away more than the page in front of you.

              An `<a>`, because this is a download and not a navigation: `Link`
              would client-side route to it and the browser would never be handed
              the attachment.
            */}
            {rows.length > 0 && (
              <a
                href={excelHref}
                className="flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm"
                style={{ border: "1px solid var(--yg-surface-2)", color: "var(--yg-text-soft)" }}
              >
                <Sheet size={15} aria-hidden /> Excel
              </a>
            )}
            <Link
              href="/requests/new"
              className="flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium"
              style={{ background: "var(--yg-accent)", color: "var(--yg-on-accent)" }}
            >
              <Plus size={15} aria-hidden /> New request
            </Link>
          </div>
        }
      >
        {seesAll ? "Reimbursements" : user.role === "DEPT_HOD" ? `${user.departmentName} reimbursements` : "My requests"}
      </PageTitle>

      <nav aria-label="Filter reimbursements" className="mb-4 flex flex-wrap items-center gap-1.5 text-xs">
        {[{ key: "", label: "All" }, ...FILTERS].map((f) => {
          const on = (filter?.key ?? "") === f.key;
          return (
            <Link
              key={f.key || "all"}
              href={f.key ? `/requests?filter=${f.key}` : "/requests"}
              aria-current={on ? "page" : undefined}
              className="rounded-full px-3 py-1.5"
              style={on
                ? { background: "var(--yg-accent)", color: "var(--yg-on-accent)" }
                : { background: "var(--yg-surface-2)", color: "var(--yg-text-soft)" }}
            >
              {f.label}
            </Link>
          );
        })}
        <form action="/requests" className="ml-auto flex items-center">
          {filter && <input type="hidden" name="filter" value={filter.key} />}
          <input
            type="search"
            name="q"
            defaultValue={query}
            placeholder="Search RB number, name, description"
            aria-label="Search reimbursements"
            className="w-60 rounded-full px-3 py-1.5 text-[12.5px] bg-[var(--yg-surface)] border border-[var(--yg-surface-2)] text-[var(--yg-text)]"
          />
        </form>
      </nav>

      <div className="mb-3 flex items-center text-[12.5px] text-text-muted">
        {totals.count > 0 && (
          <span>
            <span className="tnum">{totals.count}</span> claim{totals.count === 1 ? "" : "s"} ·{" "}
            <span className="tnum text-text"><Amount paise={totals.paise} /></span>
            {filter?.status === "APPROVED" && " to pay"}
            {pages > 1 && <> · showing <span className="tnum">{first}–{Math.min(first + rows.length - 1, totals.count)}</span></>}
          </span>
        )}
      </div>

      {rows.length === 0 && (filter || query || pageNo > 1) ? (
        <p className="py-10 text-center text-sm text-text-muted">
          {query ? `No claims match “${query}”.` : pageNo > 1 ? "There is nothing on this page." : filter!.empty}
        </p>
      ) : rows.length === 0 ? (
        <Empty
          icon={<Receipt size={24} aria-hidden />}
          title="No reimbursements yet"
          action={
            <Link href="/requests/new" className={buttonClass()} style={buttonStyle("primary")}>
              <Camera size={16} aria-hidden /> Photograph a receipt
            </Link>
          }
        >
          When you pay for something out of pocket, photograph the receipt here and your HOD
          sees it within minutes. Nothing is spent from your department&rsquo;s budget until
          Finance approves it.
        </Empty>
      ) : (
        /*
         * A list of rows, not a table. Seven columns is 870px of row, and this is
         * the screen a Member opens on a phone to see whether their claim moved —
         * the answer should not be behind a sideways swipe.
         */
        <div className="flex flex-col gap-2.5">
          {rows.map((r) => (
            <Link
              key={r.id}
              href={`/requests/${r.id}`}
              className="flex flex-col gap-3 rounded-[var(--r-card)] p-4 hover:border-accent sm:flex-row sm:items-center sm:gap-4"
              style={{ background: "var(--yg-surface)", border: "1px solid var(--yg-surface-2)" }}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tnum text-[11.5px] text-text-muted">{r.humanId}</span>
                  <StateChip state={r.status} />
                  {r.flagCount > 0 && (
                    <FlagChip severity={r.highFlags > 0 ? "HIGH" : "MEDIUM"}>
                      {r.flagCount} flag{r.flagCount === 1 ? "" : "s"}
                    </FlagChip>
                  )}
                </div>
                <span className="text-[14px]">{r.description}</span>
                <span className="text-[12px] text-text-muted">
                  {r.department} · {r.lineItem}
                  {seesAll && ` · ${r.submitter}`}
                </span>
              </div>

              <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end sm:gap-1.5">
                <span className="tnum text-[15px]"><Amount paise={r.amountPaise} /></span>
                <span className="flex items-center gap-2 text-[12px] text-text-muted">
                  {waitingOn(r.status, r.submitterRole)}
                  <Age days={r.ageDays} status={r.status} />
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {pages > 1 && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm">
          {pageNo > 1
            ? <Link href={hrefFor(pageNo - 1)} style={{ color: "var(--yg-accent)" }}>← Newer</Link>
            : <span />}
          <span className="tnum text-xs text-text-muted">Page {pageNo} of {pages}</span>
          {pageNo < pages
            ? <Link href={hrefFor(pageNo + 1)} style={{ color: "var(--yg-accent)" }}>Older →</Link>
            : <span />}
        </nav>
      )}
    </>
  );
}

/** `%` and `_` typed into the search are looked for, not treated as wildcards. */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** 7.2 — amber after 3 days without action, red after 7. Terminal states don't age. */
function Age({ days, status }: { days: number; status: string }) {
  if (["PAID", "DECLINED", "WITHDRAWN"].includes(status)) return <span className="text-xs text-text-muted">—</span>;
  const color = days >= 7 ? "var(--state-bad-fg)" : days >= 3 ? "var(--state-waiting-fg)" : "var(--yg-text-muted)";
  return <span className="tnum text-xs" style={{ color }}>{days}d</span>;
}
