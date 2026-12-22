/**
 * The print-on-demand provider, and the request it is sent.
 *
 * Same shape and same discipline as `paid/postcard/lib/postcard/providers.ts`: the function
 * here builds a request and stops. `paid/photobook/lib/photobook/gelato.ts` is what posts it.
 *
 * **Gelato, and only Gelato — B1980.** This file used to carry four builders:
 * Peecho, Cloudprinter and Lulu beside it, written from published
 * documentation, never called by anything, never confirmed against an
 * account. They were a survey of the market kept in the print path, and a
 * survey goes stale where code does not — the published shapes they were
 * written from have had two years to move, and nothing here would ever have
 * noticed. What was learned from writing them is in
 * `docs/providers/photobook.md`, which is where a comparison belongs.
 *
 * Gelato *is* measured: a live probe on 2026-09-07 (no order placed)
 * confirmed its product uids, its page-count rule, its Swiss shipment methods
 * and real prices — those are in `BOOK_SIZES` (`paid/photobook/lib/photobook/spec.ts`) rather
 * than invented. What is still unconfirmed is the shape of the *create-order*
 * request below: only the quote endpoint has been called.
 *
 * The one thing every provider shared and this keeps: it **fetches the PDF
 * from a URL** rather than accepting an upload, so a self-hosted book needs a
 * reachable, unguessable link before a single order can be placed.
 * `paid/photobook/lib/photobook/fileLink.ts` is that link.
 */

export type ProviderName = "dry-run" | "gelato";

/** How a provider gets the PDF. This is the difference that matters most. */
type FileTransfer = "fetches-from-url" | "multipart-upload";

export type ShippingAddress = {
  name: string;
  line1: string;
  line2?: string;
  postcode: string;
  city: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  email: string;
  phone?: string;
};

export type BookOrder = {
  /** Your own reference. Every provider echoes it back on the webhook. */
  reference: string;
  title: string;
  /** Interior PDF, one page per book page. */
  interiorUrl: string;
  /** Cover PDF: back, spine and front on one wide page. */
  coverUrl: string;
  interiorMd5?: string;
  coverMd5?: string;
  pageCount: number;
  trimWidthMm: number;
  trimHeightMm: number;
  copies: number;
  to: ShippingAddress;
  /** True until you actually want paper to move. */
  test: boolean;
  /** Gelato's own catalogue id for this book, e.g. `BOOK_SIZES[id].productUid`.
   * Never constructed — see the header comment. */
  productUid: string;
  /** Gelato's own shipment method id, e.g. `swiss_post_economy` or
   * `swiss_post_priority`. */
  shipmentMethodUid: string;
  /**
   * The order's own id, passed through as the payment reference — B07.
   *
   * Every builder below refuses an empty string, which is what makes it
   * impossible to reach a real provider — once one is wired up (B435) — for
   * an order that was never actually built. `dry-run` never calls these
   * functions, so a fresh clone with no payment on file is unaffected.
   */
  paymentRef: string;
};

export type PreparedRequest = {
  provider: ProviderName;
  method: "POST";
  url: string;
  /** Header names only — never the values, which are secrets. */
  authHeaders: string[];
  transfer: FileTransfer;
  /** The request body, with secrets replaced by the name of the variable that
   * would hold them. Safe to write to disk and to commit as a fixture. */
  body: unknown;
  /** What must be true before this can succeed. */
  requires: string[];
};

/**
 * B07's gate: no recorded payment, no request. Kept in the builder rather
 * than at its caller, so reaching for it by name hits the same refusal.
 */
function requirePayment(order: BookOrder): void {
  if (!order.paymentRef) {
    throw new Error("photobook provider: refusing to build a request with no recorded payment");
  }
}

// ---------------------------------------------------------------------------
// Gelato
// ---------------------------------------------------------------------------

/**
 * Gelato — the widest network, and the one that measurably prints in
 * Switzerland.
 *
 * Gelato routes to whichever partner is nearest the address, which for a
 * Swiss recipient means the Swiss book itself, printed in-country
 * (`productionCountry: "CH"`, read from a live probe on 2026-09-07). The
 * `productUid` below is copied verbatim from `BOOK_SIZES` — see the header
 * comment for what "measured" means and does not mean here.
 */
export function buildGelatoRequest(order: BookOrder): PreparedRequest {
  requirePayment(order);
  return {
    provider: "gelato",
    method: "POST",
    url: "https://order.gelatoapis.com/v4/orders",
    authHeaders: ["X-API-KEY"],
    transfer: "fetches-from-url",
    body: {
      orderType: order.test ? "draft" : "order",
      orderReferenceId: order.reference,
      customerReferenceId: order.reference,
      currency: "CHF",
      items: [
        {
          itemReferenceId: `${order.reference}-book`,
          productUid: order.productUid,
          pageCount: order.pageCount,
          quantity: order.copies,
          files: [
            { type: "cover", url: order.coverUrl },
            { type: "default", url: order.interiorUrl },
          ],
        },
      ],
      shipmentMethodUid: order.shipmentMethodUid,
      shippingAddress: gelatoAddress(order.to),
    },
    requires: [
      "GELATO_API_KEY",
      "The interior and cover PDFs reachable at a public HTTPS URL",
      "orderType 'draft' first: Gelato validates the files without printing",
      "This create-order shape confirmed against a live call — only the quote endpoint has been, so far",
    ],
  };
}

function gelatoAddress(to: ShippingAddress) {
  return {
    firstName: to.name.split(" ").slice(0, -1).join(" ") || to.name,
    lastName: to.name.split(" ").slice(-1).join(" "),
    addressLine1: to.line1,
    addressLine2: to.line2,
    city: to.city,
    postCode: to.postcode,
    country: to.country,
    email: to.email,
    phone: to.phone,
  };
}

/** One book in a bundle: its own files and page count, one line of the Gelato order. */
export type BundleBook = {
  /** The book's own reference; the order line is `<reference>-book`. */
  reference: string;
  interiorUrl: string;
  coverUrl: string;
  pageCount: number;
  productUid: string;
  copies: number;
};

/**
 * Several books in one Gelato order (PER-235): one parcel, one postage. The
 * same rules as `BookOrder`, with one line per book.
 */
export type BundleOrder = {
  reference: string;
  books: BundleBook[];
  to: ShippingAddress;
  test: boolean;
  shipmentMethodUid: string;
  paymentRef: string;
};

export function buildGelatoBundleRequest(order: BundleOrder): PreparedRequest {
  if (!order.paymentRef) throw new Error("photobook provider: refusing to build a request with no recorded payment");
  if (!order.books.length) throw new Error("photobook provider: a bundle needs at least one book");
  const lines = new Set(order.books.map((b) => b.reference));
  if (lines.size !== order.books.length) throw new Error("photobook provider: the same book twice in one bundle");
  return {
    provider: "gelato",
    method: "POST",
    url: "https://order.gelatoapis.com/v4/orders",
    authHeaders: ["X-API-KEY"],
    transfer: "fetches-from-url",
    body: {
      orderType: order.test ? "draft" : "order",
      orderReferenceId: order.reference,
      customerReferenceId: order.reference,
      currency: "CHF",
      items: order.books.map((b) => ({
        itemReferenceId: `${b.reference}-book`,
        productUid: b.productUid,
        pageCount: b.pageCount,
        quantity: b.copies,
        files: [
          { type: "cover", url: b.coverUrl },
          { type: "default", url: b.interiorUrl },
        ],
      })),
      shipmentMethodUid: order.shipmentMethodUid,
      shippingAddress: gelatoAddress(order.to),
    },
    requires: ["GELATO_API_KEY", "Every book's PDFs reachable at a public HTTPS URL", "orderType 'draft' first"],
  };
}

/** What can be used today, with no account, for development. */
export function availableProviders(): Record<ProviderName, { ready: boolean; note: string }> {
  return {
    "dry-run": {
      ready: true,
      note: "Writes print-ready PDFs to ./out/photobooks. No account, no network.",
    },
    gelato: {
      ready: Boolean(process.env.GELATO_API_KEY),
      note: process.env.GELATO_API_KEY
        ? "Wired, against a measured catalogue. The create-order shape is still unconfirmed — only the quote endpoint has been called live."
        : "Request builder written and tested, against a measured catalogue. Needs GELATO_API_KEY and a placed order to confirm the create-order shape.",
    },
  };
}
