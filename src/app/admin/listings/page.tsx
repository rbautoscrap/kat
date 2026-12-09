import Link from "next/link";
import type { ListingCategory, ListingSaleStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ListingAdminControls } from "@/components/admin/ListingAdminControls";
import {
  CategoryFilter,
  type ListingSort,
} from "@/components/admin/CategoryFilter";
import {
  SaleStatusFilter,
  type SaleFilter,
} from "@/components/admin/SaleStatusFilter";
import { AdminListingSearch } from "@/components/admin/AdminListingSearch";
import { AdminPagination } from "@/components/admin/AdminPagination";
import { LiveAuctionFolderImport } from "@/components/admin/LiveAuctionFolderImport";
import { NewListingModal } from "@/components/admin/NewListingModal";
import { AdminListingOffersCell } from "@/components/admin/AdminListingOffersCell";
import { buildListingSearchWhere } from "@/lib/admin-listing-search";
import {
  ADMIN_PAGE_SIZE,
  buildPageHref,
  parsePage,
  totalPages,
} from "@/lib/admin-pagination";
import {
  ADMIN_CATEGORY_LABELS,
  SALE_STATUS_ADMIN_LABELS,
} from "@/lib/admin-labels";
import {
  adminTableClass,
  adminTableScrollClass,
  adminTdActionsClass,
  adminTdClass,
  adminThClass,
} from "@/lib/admin-ui";
import { displayAccumulatedDays } from "@/lib/listing-actions";
import {
  formatCostWon,
  getInventoryCostSummary,
} from "@/lib/inventory-cost";
import { publicMenuWhere } from "@/lib/listing-menus";
import { canonicalizeStorageLocation } from "@/lib/storage-location";
import {
  compareListingsForDisplay,
  orderByIds,
} from "@/lib/listing-shuffle";

export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<{
    category?: string;
    sort?: string;
    page?: string;
    q?: string;
    sale?: string;
    storage?: string;
  }>;
};

type CostTier = "high" | "mid" | null;

const COST_ORANGE_MIN = 4_000_000;
const COST_RED_MIN = 10_000_000;

function parseCostPrice(value?: string | null): number | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, "");
  if (!digits) return null;
  const n = Number(digits);
  return Number.isFinite(n) ? n : null;
}

function costTier(cost: number | null): CostTier {
  if (cost == null) return null;
  if (cost >= COST_RED_MIN) return "high";
  if (cost >= COST_ORANGE_MIN) return "mid";
  return null;
}

function parseCategory(value?: string): ListingCategory | "ALL" {
  if (
    value === "CAR_LISTINGS" ||
    value === "CONSIGNMENT_SALE" ||
    value === "LIVE_AUCTION" ||
    value === "STAND_BY" ||
    value === "DRIVABLE_CARS"
  ) {
    return value;
  }
  return "ALL";
}

function parseSort(value?: string): ListingSort {
  if (
    value === "price_desc" ||
    value === "price_asc" ||
    value === "days_desc" ||
    value === "offers_desc" ||
    value === "views_desc"
  ) {
    return value;
  }
  return "newest";
}

function daysSortValue(listing: {
  inboundDate?: string | null;
  accumulatedDays?: string | null;
}) {
  return displayAccumulatedDays(listing) ?? -1;
}

function parseSale(value?: string): SaleFilter {
  if (
    value === "AVAILABLE" ||
    value === "RESERVED" ||
    value === "SOLD"
  ) {
    return value;
  }
  return "ALL";
}

function storageWhere(value?: string): Prisma.ListingWhereInput {
  const raw = value?.trim() ?? "";
  if (!raw) return {};
  if (raw === "UNASSIGNED" || raw === "미지정") {
    return {
      OR: [{ storageLocation: null }, { storageLocation: "" }],
    };
  }
  const canonical = canonicalizeStorageLocation(raw);
  if (!canonical) return {};
  if (canonical === "진천사업소") {
    return { storageLocation: { contains: "진천" } };
  }
  if (canonical === "북충주사업소") {
    return { storageLocation: { contains: "북충주" } };
  }
  if (canonical === "충주사업소") {
    return {
      AND: [
        { storageLocation: { contains: "충주" } },
        { NOT: { storageLocation: { contains: "북충주" } } },
      ],
    };
  }
  return { storageLocation: canonical };
}

function costSortValue(
  costPrice: string | null | undefined,
  missing: number,
) {
  return parseCostPrice(costPrice) ?? missing;
}

export default async function AdminListingsPage({ searchParams }: Props) {
  const params = await searchParams;
  const category = parseCategory(params.category);
  const sort = parseSort(params.sort);
  const sale = parseSale(params.sale);
  const page = parsePage(params.page);
  const q = params.q?.trim() ?? "";
  const storage = params.storage?.trim() ?? "";

  const searchWhere = buildListingSearchWhere(q);
  /** Used Parts is peer-to-peer — never listed in admin inventory. */
  const excludePartsWhere: Prisma.ListingWhereInput = {
    NOT: { category: "USED_PARTS" },
  };
  const categoryWhere: Prisma.ListingWhereInput =
    category === "ALL" ? {} : publicMenuWhere(category);
  const saleWhere: Prisma.ListingWhereInput =
    sale === "ALL" ? {} : { saleStatus: sale };
  const locationWhere = storageWhere(storage);

  const where: Prisma.ListingWhereInput = {
    AND: [
      excludePartsWhere,
      categoryWhere,
      saleWhere,
      searchWhere,
      locationWhere,
    ],
  };

  // Category pill counts: search + sale filter (ignore category)
  const categoryCountWhere: Prisma.ListingWhereInput = {
    AND: [excludePartsWhere, saleWhere, searchWhere, locationWhere],
  };
  // Sale pill counts: search + category filter (ignore sale)
  const saleCountWhere: Prisma.ListingWhereInput = {
    AND: [excludePartsWhere, categoryWhere, searchWhere, locationWhere],
  };

  const [total, grouped, saleGrouped, offerListingCount, inventory] =
    await Promise.all([
      prisma.listing.count({ where }),
      prisma.listing.groupBy({
        by: ["category"],
        where: categoryCountWhere,
        _count: { _all: true },
      }),
      prisma.listing.groupBy({
        by: ["saleStatus"],
        where: saleCountWhere,
        _count: { _all: true },
      }),
      prisma.listing.count({
        where: {
          AND: [where, { purchaseOffers: { some: {} } }],
        },
      }),
      getInventoryCostSummary(),
    ]);

  const availableCostTotal = inventory.total;

  const pages = totalPages(total);
  const currentPage = Math.min(page, pages);
  const skip = (currentPage - 1) * ADMIN_PAGE_SIZE;

  const include = {
    author: { select: { name: true, email: true } },
    _count: { select: { purchaseOffers: true } },
    purchaseOffers: {
      orderBy: { createdAt: "desc" as const },
      take: 8,
      select: {
        id: true,
        amount: true,
        currency: true,
        createdAt: true,
        user: { select: { name: true } },
      },
    },
  } as const;

  type AdminListingRow = Prisma.ListingGetPayload<{ include: typeof include }>;
  let listings: AdminListingRow[] = [];

  if (sort === "newest") {
    // Honor admin “상단” (bumpedAt, 24h) — createdAt-only order made the button look broken.
    const rows = await prisma.listing.findMany({
      where,
      select: {
        id: true,
        saleStatus: true,
        bumpedAt: true,
        createdAt: true,
      },
    });
    rows.sort((a, b) => compareListingsForDisplay(a, b));
    const pageIds = rows.slice(skip, skip + ADMIN_PAGE_SIZE).map((r) => r.id);
    if (pageIds.length === 0) {
      listings = [];
    } else {
      const pageRows = await prisma.listing.findMany({
        where: { id: { in: pageIds } },
        include,
      });
      listings = orderByIds(pageRows, pageIds);
    }
  } else if (sort === "views_desc") {
    listings = await prisma.listing.findMany({
      where,
      orderBy: [{ viewCount: "desc" }, { createdAt: "desc" }],
      skip,
      take: ADMIN_PAGE_SIZE,
      include,
    });
  } else if (sort === "offers_desc") {
    const rows = await prisma.listing.findMany({
      where,
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { purchaseOffers: true } },
      },
    });
    rows.sort((a, b) => {
      const ca = a._count.purchaseOffers;
      const cb = b._count.purchaseOffers;
      if (ca !== cb) return cb - ca;
      if (a.updatedAt.getTime() !== b.updatedAt.getTime()) {
        return b.updatedAt.getTime() - a.updatedAt.getTime();
      }
      return b.createdAt.getTime() - a.createdAt.getTime();
    });
    const pageIds = rows.slice(skip, skip + ADMIN_PAGE_SIZE).map((r) => r.id);
    if (pageIds.length === 0) {
      listings = [];
    } else {
      const pageRows = await prisma.listing.findMany({
        where: { id: { in: pageIds } },
        include,
      });
      const byId = new Map(pageRows.map((row) => [row.id, row]));
      listings = pageIds
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row));
    }
  } else {
    // Lightweight id list for numeric cost / days sort, then fetch page rows
    const rows = await prisma.listing.findMany({
      where,
      select: {
        id: true,
        costPrice: true,
        createdAt: true,
        inboundDate: true,
        accumulatedDays: true,
      },
    });

    if (sort === "days_desc") {
      rows.sort((a, b) => {
        const da = daysSortValue(a);
        const db = daysSortValue(b);
        if (da !== db) return db - da;
        return b.createdAt.getTime() - a.createdAt.getTime();
      });
    } else {
      const missing = sort === "price_desc" ? -1 : Number.POSITIVE_INFINITY;
      rows.sort((a, b) => {
        const ca = costSortValue(a.costPrice, missing);
        const cb = costSortValue(b.costPrice, missing);
        if (ca !== cb) {
          return sort === "price_desc" ? cb - ca : ca - cb;
        }
        return b.createdAt.getTime() - a.createdAt.getTime();
      });
    }

    const pageIds = rows.slice(skip, skip + ADMIN_PAGE_SIZE).map((r) => r.id);
    if (pageIds.length === 0) {
      listings = [];
    } else {
      const pageRows = await prisma.listing.findMany({
        where: { id: { in: pageIds } },
        include,
      });
      const byId = new Map(pageRows.map((row) => [row.id, row]));
      listings = pageIds
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row));
    }
  }

  const counts = {
    ALL: grouped.reduce((sum, row) => sum + row._count._all, 0),
    CAR_LISTINGS: 0,
    CONSIGNMENT_SALE: 0,
    LIVE_AUCTION: 0,
    STAND_BY: 0,
    DRIVABLE_CARS: 0,
    USED_PARTS: 0,
  } as Record<ListingCategory | "ALL", number>;

  for (const row of grouped) {
    counts[row.category] = row._count._all;
  }

  const saleCounts: Record<SaleFilter, number> = {
    ALL: saleGrouped.reduce((sum, row) => sum + row._count._all, 0),
    AVAILABLE: 0,
    RESERVED: 0,
    SOLD: 0,
  };
  for (const row of saleGrouped) {
    saleCounts[row.saleStatus as ListingSaleStatus] = row._count._all;
  }

  const queryParams = {
    sort,
    category: category === "ALL" ? undefined : category,
    sale: sale === "ALL" ? undefined : sale,
    q: q || undefined,
    storage: storage || undefined,
  };

  return (
    <div className="rounded-sm border border-[var(--line)] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-tight text-neutral-900">
            매물 관리
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-neutral-500">
            한 페이지에 {ADMIN_PAGE_SIZE}개씩 표시됩니다.
            {q ? (
              <>
                {" "}
                · 검색 결과{" "}
                <span className="font-medium text-neutral-700">
                  {total.toLocaleString("ko-KR")}건
                </span>
              </>
            ) : null}
            {offerListingCount > 0 ? (
              <>
                {" "}
                ·{" "}
                <Link
                  href={buildPageHref("/admin/listings", 1, {
                    ...queryParams,
                    sort: "offers_desc",
                    page: undefined,
                  })}
                  className="font-medium text-amber-800 underline-offset-2 hover:underline"
                >
                  오퍼 접수 {offerListingCount.toLocaleString("ko-KR")}건
                </Link>
              </>
            ) : null}
          </p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-sky-900">
            재고 원가 합계{" "}
            <span className="font-semibold tabular-nums">
              {formatCostWon(availableCostTotal)}
            </span>
            <span className="text-sky-700/80">
              {" "}
              ·{" "}
              {inventory.soldCount > 0
                ? `판매완료 ${inventory.soldCount.toLocaleString("ko-KR")}대 차감 · 판매중 ${inventory.count.toLocaleString("ko-KR")}대`
                : `판매중 ${inventory.count.toLocaleString("ko-KR")}대`}
            </span>
          </p>
          <p className="mt-1 text-[12.5px] leading-relaxed text-neutral-500">
            원가{" "}
            <span className="font-medium text-orange-700">
              400만~1,000만 미만 · 주황
            </span>
            {" · "}
            <span className="font-medium text-red-700">
              1,000만 이상 · 빨강
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/inventory"
            className="inline-flex h-9 items-center rounded-md border border-neutral-300 bg-white px-3 text-[13px] font-medium text-neutral-800 transition hover:bg-neutral-50"
          >
            재고 PDF
          </Link>
          <LiveAuctionFolderImport />
          <NewListingModal />
        </div>
      </div>

      <AdminListingSearch
        q={q}
        category={category}
        sort={sort}
        sale={sale}
      />
      <CategoryFilter
        current={category}
        counts={counts}
        sort={sort}
        q={q}
        sale={sale}
      />
      <SaleStatusFilter
        current={sale}
        counts={saleCounts}
        category={category}
        sort={sort}
        q={q}
      />

      <div className={adminTableScrollClass}>
        <table className={adminTableClass}>
          <colgroup>
            <col style={{ width: "18%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "11%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "7%" }} />
            <col style={{ width: "7%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "9%" }} />
            <col style={{ width: "23%" }} />
          </colgroup>
          <thead>
            <tr>
              <th className={adminThClass}>제목</th>
              <th className={adminThClass}>카테고리</th>
              <th className={adminThClass}>원가</th>
              <th className={`${adminThClass} text-center`}>오퍼</th>
              <th className={`${adminThClass} text-center`}>누적일</th>
              <th className={`${adminThClass} text-center`}>조회</th>
              <th className={adminThClass}>등록자</th>
              <th className={adminThClass}>등록일</th>
              <th className={`${adminThClass} admin-th-actions text-right`}>
                작업
              </th>
            </tr>
          </thead>
          <tbody>
            {listings.map((listing) => {
              const offerCount = listing._count.purchaseOffers;
              const hasOffers = offerCount > 0;
              const latestOfferAt = listing.purchaseOffers[0]?.createdAt ?? null;
              const hasUnreadOffers =
                hasOffers &&
                Boolean(latestOfferAt) &&
                (!listing.offersSeenAt ||
                  latestOfferAt!.getTime() > listing.offersSeenAt.getTime());
              const cost = parseCostPrice(listing.costPrice);
              const tier = costTier(cost);
              const days = displayAccumulatedDays(listing);

              // Unread offers: orange. After admin views the listing: white (unless cost tier).
              const rowClass = hasUnreadOffers
                ? "bg-orange-100 hover:bg-orange-100/90"
                : tier === "high"
                  ? "bg-red-50 hover:bg-red-100/80"
                  : tier === "mid"
                    ? "bg-orange-50 hover:bg-orange-100/70"
                    : "bg-white hover:bg-neutral-50/70";

              const edgeClass = hasUnreadOffers
                ? "border-l-[3px] border-l-orange-500"
                : tier === "high"
                  ? "border-l-[3px] border-l-red-600"
                  : tier === "mid"
                    ? "border-l-[3px] border-l-orange-500"
                    : "border-l-[3px] border-l-transparent";

              return (
                <tr key={listing.id} className={rowClass}>
                  <td className={`${adminTdClass} ${edgeClass}`}>
                    <div className="min-w-0 space-y-1.5">
                      <Link
                        href={`/listings/${listing.id}`}
                        className={`block truncate text-[13.5px] font-medium leading-snug hover:underline ${
                          hasUnreadOffers
                            ? "text-orange-950"
                            : tier === "high"
                              ? "text-red-900"
                              : tier === "mid"
                                ? "text-orange-950"
                                : "text-neutral-800"
                        }`}
                        title={listing.title}
                      >
                        {listing.title}
                      </Link>
                      <div className="flex flex-wrap gap-1">
                        {listing.saleStatus !== "AVAILABLE" ? (
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[12.5px] font-medium leading-none ${
                              listing.saleStatus === "SOLD"
                                ? "bg-neutral-800 text-white"
                                : "bg-sky-100 text-sky-900"
                            }`}
                          >
                            {SALE_STATUS_ADMIN_LABELS[listing.saleStatus]}
                          </span>
                        ) : null}
                        {tier === "high" ? (
                          <span className="inline-flex rounded bg-red-100 px-1.5 py-0.5 text-[12.5px] font-medium leading-none text-red-800">
                            고원가
                          </span>
                        ) : null}
                        {tier === "mid" ? (
                          <span className="inline-flex rounded bg-orange-100 px-1.5 py-0.5 text-[12.5px] font-medium leading-none text-orange-800">
                            주의 원가
                          </span>
                        ) : null}
                        {hasUnreadOffers ? (
                          <span className="inline-flex rounded bg-orange-200 px-1.5 py-0.5 text-[12.5px] font-medium leading-none text-orange-950">
                            오퍼 접수
                          </span>
                        ) : hasOffers ? (
                          <span className="inline-flex rounded bg-neutral-100 px-1.5 py-0.5 text-[12.5px] font-medium leading-none text-neutral-600">
                            오퍼 확인됨
                          </span>
                        ) : null}
                        {listing.category === "LIVE_AUCTION" &&
                        listing.auctionEndsAt &&
                        listing.auctionEndsAt.getTime() <= Date.now() ? (
                          <span className="inline-flex rounded bg-neutral-800 px-1.5 py-0.5 text-[12.5px] font-medium leading-none text-white">
                            경매 마감
                          </span>
                        ) : listing.category === "LIVE_AUCTION" &&
                          listing.auctionEndsAt ? (
                          <span className="inline-flex rounded bg-rose-100 px-1.5 py-0.5 text-[12.5px] font-medium leading-none text-rose-900">
                            경매 진행
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </td>
                  <td className={adminTdClass}>
                    <span className="inline-flex max-w-full truncate rounded-full bg-neutral-100 px-2.5 py-1 text-[12.5px] text-neutral-700">
                      {ADMIN_CATEGORY_LABELS[listing.category]}
                    </span>
                  </td>
                  <td className={adminTdClass}>
                    {cost != null ? (
                      <span
                        className={`max-w-full truncate text-[12.5px] font-semibold tabular-nums ${
                          tier === "high"
                            ? "text-red-800"
                            : tier === "mid"
                              ? "text-orange-800"
                              : "text-neutral-700"
                        }`}
                        title={formatCostWon(cost)}
                      >
                        {formatCostWon(cost)}
                      </span>
                    ) : (
                      <span className="text-[13px] text-neutral-400">—</span>
                    )}
                  </td>
                  <td
                    className={`${adminTdClass} text-center text-[12.5px] tabular-nums`}
                  >
                    <AdminListingOffersCell
                      offers={listing.purchaseOffers.map((o) => ({
                        id: o.id,
                        amount: o.amount,
                        currency: o.currency,
                        userName: o.user.name,
                      }))}
                    />
                    {offerCount > listing.purchaseOffers.length ? (
                      <p className="mt-1 text-[11px] text-amber-800/80">
                        외{" "}
                        {(
                          offerCount - listing.purchaseOffers.length
                        ).toLocaleString("ko-KR")}
                        건
                      </p>
                    ) : null}
                  </td>
                  <td
                    className={`${adminTdClass} text-center text-[12.5px] tabular-nums`}
                    title="낙찰일 기준 누적일"
                  >
                    {days != null ? (
                      <span
                        className={
                          days >= 30
                            ? "font-semibold text-red-600"
                            : "text-neutral-600"
                        }
                      >
                        {days.toLocaleString("ko-KR")}
                      </span>
                    ) : (
                      <span className="text-neutral-400" title="낙찰일자 미입력">
                        —
                      </span>
                    )}
                  </td>
                  <td
                    className={`${adminTdClass} text-center text-[12.5px] tabular-nums ${
                      listing.viewCount >= 300
                        ? "font-semibold text-blue-600"
                        : "text-neutral-600"
                    }`}
                    title="상세 페이지 조회수 (관리자 전용)"
                  >
                    {listing.viewCount > 0
                      ? listing.viewCount.toLocaleString("ko-KR")
                      : "0"}
                  </td>
                  <td
                    className={`${adminTdClass} truncate text-[13px] text-neutral-600 sm:text-[13.5px]`}
                    title={listing.author.name}
                  >
                    {listing.author.name}
                  </td>
                  <td
                    className={`${adminTdClass} whitespace-nowrap text-[12.5px] text-neutral-500 sm:text-[13px]`}
                  >
                    {listing.createdAt.toISOString().slice(0, 10)}
                  </td>
                  <td className={`${adminTdActionsClass} admin-td-actions`}>
                    <ListingAdminControls
                      listingId={listing.id}
                      category={listing.category}
                      saleStatus={listing.saleStatus}
                      linkedMenus={listing.linkedMenus}
                    />
                  </td>
                </tr>
              );
            })}
            {listings.length === 0 && (
              <tr>
                <td
                  colSpan={8}
                  className="px-4 py-10 text-center text-[13.5px] text-neutral-500"
                >
                  {q
                    ? `"${q}" 검색 결과가 없습니다.`
                    : sale !== "ALL"
                      ? `${SALE_STATUS_ADMIN_LABELS[sale]} 매물이 없습니다.`
                      : "조건에 맞는 매물이 없습니다."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <AdminPagination
        basePath="/admin/listings"
        page={currentPage}
        total={total}
        pageSize={ADMIN_PAGE_SIZE}
        params={queryParams}
      />
    </div>
  );
}
