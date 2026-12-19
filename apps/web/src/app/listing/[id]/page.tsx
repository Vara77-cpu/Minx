"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Flag,
  Heart,
  LoaderCircle,
  MapPin,
  MessageCircle,
  ShieldCheck,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000"
).replace(/\/+$/, "");

type ListingImage = {
  url: string;
  display_order: number;
};

type ListingDetails = {
  id: number;
  title: string;
  description: string;
  category: string;
  category_id: string;
  price: number;
  condition: string;
  location: string;
  time: string | null;
  image: string;
  images: ListingImage[];
  seller: {
    id: string | null;
    name: string;
  };
};

type ReportReason =
  | "scam_or_fraud"
  | "prohibited_item"
  | "misleading_information"
  | "duplicate_listing"
  | "other";

const REPORT_REASONS: { value: ReportReason; label: string }[] = [
  { value: "scam_or_fraud", label: "Scam or fraud" },
  { value: "prohibited_item", label: "Prohibited or unsafe item" },
  { value: "misleading_information", label: "Misleading information" },
  { value: "duplicate_listing", label: "Duplicate listing" },
  { value: "other", label: "Other concern" },
];

function formatPrice(value: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatPostedDate(value?: string | null) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

async function getAccessToken() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error(error.message);
  return data.session?.access_token ?? null;
}

export default function ListingDetailsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const listingId = Number(params.id);

  const [listing, setListing] = useState<ListingDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState("");
  const [selectedImage, setSelectedImage] = useState(0);
  const [isSaved, setIsSaved] = useState(false);
  const [saveLoading, setSaveLoading] = useState(false);
  const [contactLoading, setContactLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState("");

  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ReportReason>("scam_or_fraud");
  const [reportDetails, setReportDetails] = useState("");
  const [reportLoading, setReportLoading] = useState(false);
  const [reportMessage, setReportMessage] = useState("");
  const [reportSuccess, setReportSuccess] = useState(false);

  const galleryImages = useMemo(() => {
    if (!listing) return [];
    const images = (Array.isArray(listing.images) ? listing.images : [])
      .filter((image) => image && typeof image.url === "string" && image.url.trim())
      .sort((a, b) => a.display_order - b.display_order);
    if (images.length > 0) return images;
    return listing.image ? [{ url: listing.image, display_order: 0 }] : [];
  }, [listing]);

  const loadListing = useCallback(async () => {
    if (!Number.isSafeInteger(listingId) || listingId <= 0) {
      setPageError("This listing link is invalid.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setPageError("");
    try {
      const response = await fetch(`${API_BASE_URL}/api/listings/${listingId}`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(body.detail || `Unable to load this listing (${response.status}).`);
      }

      const item = body.item as ListingDetails | undefined;
      if (!item || Number(item.id) !== listingId) {
        throw new Error("The server returned an invalid listing response.");
      }
      setListing(item);
      setSelectedImage(0);

      // Saved-item status is optional; a wishlist/session error must not hide
      // an otherwise valid public listing page.
      let token: string | null = null;
      try {
        token = await getAccessToken();
      } catch {
        token = null;
      }
      if (token) {
        try {
          const savedResponse = await fetch(`${API_BASE_URL}/api/my/saved-items`, {
            headers: {
              Accept: "application/json",
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
          });
          const savedBody = await savedResponse.json().catch(() => ({}));
          if (savedResponse.ok && Array.isArray(savedBody.items)) {
            setIsSaved(savedBody.items.some((saved: { id?: number }) => Number(saved.id) === listingId));
          }
        } catch {
          // Keep the public listing usable if the saved-items service is offline.
        }
      }
    } catch (error) {
      setPageError(error instanceof Error ? error.message : "Unable to load this listing.");
      setListing(null);
    } finally {
      setLoading(false);
    }
  }, [listingId]);

  useEffect(() => {
    void loadListing();
  }, [loadListing]);

  async function toggleSavedListing() {
    if (!listing || saveLoading) return;
    setSaveLoading(true);
    setActionMessage("");
    try {
      const token = await getAccessToken();
      if (!token) {
        router.push("/auth");
        return;
      }
      const response = await fetch(
        isSaved
          ? `${API_BASE_URL}/api/my/saved-items/${listing.id}`
          : `${API_BASE_URL}/api/my/saved-items`,
        {
          method: isSaved ? "DELETE" : "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          ...(!isSaved ? { body: JSON.stringify({ listing_id: listing.id }) } : {}),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || "Unable to update your saved items.");
      setIsSaved(!isSaved);
      setActionMessage(isSaved ? "Removed from your saved items." : "Saved to your MINX account.");
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Unable to update saved items.");
    } finally {
      setSaveLoading(false);
    }
  }

  async function contactSeller() {
    if (!listing || contactLoading) return;
    setContactLoading(true);
    setActionMessage("");
    try {
      const token = await getAccessToken();
      if (!token) {
        router.push("/auth");
        return;
      }
      const response = await fetch(`${API_BASE_URL}/api/conversations`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ listing_id: listing.id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || "Unable to open this conversation.");
      const conversationId = body.conversation?.id;
      if (!conversationId) throw new Error("MINX did not return a conversation ID.");
      router.push(`/messages?conversation=${encodeURIComponent(String(conversationId))}`);
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Unable to contact the seller.");
    } finally {
      setContactLoading(false);
    }
  }

  async function submitReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!listing || reportLoading) return;
    setReportLoading(true);
    setReportMessage("");
    setReportSuccess(false);
    try {
      const token = await getAccessToken();
      if (!token) {
        router.push("/auth");
        return;
      }
      const response = await fetch(`${API_BASE_URL}/api/listings/${listing.id}/report`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason: reportReason, details: reportDetails.trim() }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.detail || "Unable to submit this report.");
      setReportSuccess(true);
      setReportMessage(body.message || "Your report has been sent to MINX for review.");
      setReportDetails("");
    } catch (error) {
      setReportMessage(error instanceof Error ? error.message : "Unable to submit this report.");
    } finally {
      setReportLoading(false);
    }
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#080a08] text-white">
        <div className="flex items-center gap-3 text-sm text-white/55">
          <LoaderCircle className="h-5 w-5 animate-spin text-lime-300" />
          Loading listing…
        </div>
      </main>
    );
  }

  if (!listing) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#080a08] px-5 text-white">
        <section className="w-full max-w-lg rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-lime-300">MINX MARKETPLACE</p>
          <h1 className="mt-4 text-3xl font-black">Listing unavailable</h1>
          <p className="mt-3 text-sm leading-6 text-white/55">{pageError || "This item may have been removed or is no longer active."}</p>
          <Link href="/" className="mt-7 inline-flex items-center gap-2 rounded-xl bg-lime-300 px-5 py-3 text-sm font-bold text-black hover:bg-lime-200">
            <ArrowLeft size={16} /> Back to marketplace
          </Link>
        </section>
      </main>
    );
  }

  const activeImage = galleryImages[selectedImage]?.url;
  const sellerName = listing.seller?.name || "MINX Member";
  const sellerInitial = sellerName.trim().charAt(0).toUpperCase() || "M";

  return (
    <main className="min-h-screen bg-[#080a08] text-white">
      <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        <div className="absolute -right-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-lime-300/[0.07] blur-[130px]" />
        <div className="absolute -bottom-48 -left-40 h-[28rem] w-[28rem] rounded-full bg-emerald-300/[0.035] blur-[130px]" />
      </div>

      <div className="relative mx-auto max-w-[1380px] px-4 pb-20 pt-5 sm:px-6 lg:px-8">
        <header className="mb-7 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.09] pb-5">
          <Link href="/" className="inline-flex items-center gap-2 text-xl font-black tracking-tight" aria-label="MINX home">
            <span className="grid h-9 w-9 place-items-center -rotate-3 rounded-xl bg-lime-300 text-lg text-black">M</span>
            MINX<span className="-ml-2 text-lime-300">.</span>
          </Link>
          <nav className="flex items-center gap-3 text-sm">
            <Link href="/messages" className="rounded-xl border border-white/10 px-3 py-2 text-white/65 transition hover:border-lime-300/30 hover:text-lime-200">Messages</Link>
            <Link href="/account" className="rounded-xl border border-white/10 px-3 py-2 text-white/65 transition hover:border-lime-300/30 hover:text-lime-200">My account</Link>
            <Link href="/" className="inline-flex items-center gap-2 rounded-xl bg-lime-300 px-3 py-2 font-bold text-black transition hover:bg-lime-200"><ArrowLeft size={15} /> Marketplace</Link>
          </nav>
        </header>

        <div className="mb-6 flex flex-wrap items-center gap-2 text-xs text-white/40">
          <Link href="/" className="transition hover:text-lime-200">Marketplace</Link>
          <span>/</span>
          <span>{listing.category}</span>
          <span>/</span>
          <span className="max-w-[50vw] truncate text-white/70">{listing.title}</span>
        </div>

        <section className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(340px,0.7fr)] xl:gap-8">
          <div className="space-y-5">
            <div className="overflow-hidden rounded-[28px] border border-white/10 bg-[#10150d] shadow-[0_28px_90px_rgba(0,0,0,0.35)]">
              <div className="relative flex min-h-[340px] items-center justify-center bg-[radial-gradient(circle_at_50%_40%,rgba(162,243,11,0.10),transparent_55%),#0b0e09] sm:min-h-[540px]">
                {activeImage ? (
                  <img src={activeImage} alt={listing.title} className="max-h-[72vh] w-full object-contain" />
                ) : (
                  <div className="flex min-h-[340px] w-full flex-col items-center justify-center text-lime-200/60 sm:min-h-[540px]">
                    <span className="text-5xl font-black tracking-tighter">MINX.</span>
                    <span className="mt-2 text-[10px] font-bold tracking-[0.24em]">PHOTO NOT AVAILABLE</span>
                  </div>
                )}
                <span className="absolute left-4 top-4 rounded-full border border-lime-300/20 bg-black/60 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-lime-200 backdrop-blur">{listing.condition}</span>
                {galleryImages.length > 1 && (
                  <>
                    <button type="button" onClick={() => setSelectedImage((current) => (current - 1 + galleryImages.length) % galleryImages.length)} aria-label="Previous photo" className="absolute left-3 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-white/10 bg-black/65 text-white transition hover:border-lime-300/50 hover:text-lime-200"><ChevronLeft size={19} /></button>
                    <button type="button" onClick={() => setSelectedImage((current) => (current + 1) % galleryImages.length)} aria-label="Next photo" className="absolute right-3 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full border border-white/10 bg-black/65 text-white transition hover:border-lime-300/50 hover:text-lime-200"><ChevronRight size={19} /></button>
                    <span className="absolute bottom-4 right-4 rounded-full border border-white/10 bg-black/70 px-3 py-1.5 text-xs text-white/75">{selectedImage + 1} / {galleryImages.length}</span>
                  </>
                )}
              </div>
              {galleryImages.length > 1 && (
                <div className="flex gap-3 overflow-x-auto border-t border-white/[0.08] p-3 sm:p-4">
                  {galleryImages.map((image, index) => (
                    <button key={`${image.url}-${index}`} type="button" onClick={() => setSelectedImage(index)} aria-label={`Show photo ${index + 1}`} aria-pressed={selectedImage === index} className={`h-20 w-20 shrink-0 overflow-hidden rounded-xl border-2 bg-black/30 transition sm:h-24 sm:w-24 ${selectedImage === index ? "border-lime-300 shadow-[0_0_22px_rgba(162,243,11,0.18)]" : "border-white/10 opacity-65 hover:opacity-100"}`}>
                      <img src={image.url} alt={`${listing.title} photo ${index + 1}`} className="h-full w-full object-cover" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <section className="rounded-3xl border border-white/[0.09] bg-[#101510]/85 p-5 sm:p-7">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-lime-200"><ShieldCheck size={15} /> Item description</div>
              <h2 className="mt-3 text-xl font-bold sm:text-2xl">About this item</h2>
              <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-white/65">{listing.description?.trim() || "The seller has not added a description for this item."}</p>
              <div className="mt-6 grid gap-3 border-t border-white/[0.08] pt-5 sm:grid-cols-2">
                <div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/35">Category</p><p className="mt-1 text-sm font-semibold text-white/85">{listing.category}</p></div>
                <div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/35">Condition</p><p className="mt-1 text-sm font-semibold text-white/85">{listing.condition}</p></div>
                <div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/35">Location</p><p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-white/85"><MapPin size={14} className="text-lime-300" />{listing.location}</p></div>
                <div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/35">Posted</p><p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-white/85"><CalendarDays size={14} className="text-lime-300" />{formatPostedDate(listing.time)}</p></div>
              </div>
            </section>
          </div>

          <aside className="space-y-5 lg:sticky lg:top-6">
            <section className="rounded-3xl border border-lime-300/20 bg-[radial-gradient(ellipse_at_100%_0%,rgba(162,243,11,0.10),transparent_45%),rgba(16,21,13,0.94)] p-5 shadow-[0_24px_70px_rgba(0,0,0,0.30)] sm:p-7">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-lime-200">{listing.category}</p>
              <h1 className="mt-3 text-2xl font-black leading-tight tracking-tight sm:text-3xl">{listing.title}</h1>
              <p className="mt-5 text-3xl font-black tracking-tight text-lime-200 sm:text-4xl">{formatPrice(Number(listing.price))}</p>
              <div className="mt-5 flex flex-wrap items-center gap-3 text-xs text-white/50">
                <span className="inline-flex items-center gap-1.5"><MapPin size={14} className="text-lime-300" />{listing.location}</span>
                <span className="h-1 w-1 rounded-full bg-white/25" />
                <span>{formatPostedDate(listing.time)}</span>
              </div>

              <button type="button" onClick={() => void contactSeller()} disabled={contactLoading} className="mt-7 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-lime-300 px-4 py-3 text-sm font-black text-black shadow-[0_12px_35px_rgba(162,243,11,0.15)] transition hover:-translate-y-0.5 hover:bg-lime-200 disabled:cursor-wait disabled:opacity-60">
                {contactLoading ? <LoaderCircle size={17} className="animate-spin" /> : <MessageCircle size={17} />}
                {contactLoading ? "Opening chat…" : "Chat with seller"}
              </button>
              <button type="button" onClick={() => void toggleSavedListing()} disabled={saveLoading} className="mt-3 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.035] px-4 py-3 text-sm font-bold text-white/85 transition hover:border-lime-300/35 hover:text-lime-200 disabled:opacity-60">
                {saveLoading ? <LoaderCircle size={17} className="animate-spin" /> : <Heart size={17} fill={isSaved ? "currentColor" : "none"} className={isSaved ? "text-lime-200" : ""} />}
                {isSaved ? "Saved to your account" : "Save this listing"}
              </button>
              {actionMessage && <p role="status" className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3 text-xs leading-5 text-white/65">{actionMessage}</p>}
              <p className="mt-5 text-center text-[11px] leading-5 text-white/35">MINX connects buyers and sellers. Discuss the item and arrange the transaction directly with the seller.</p>
            </section>

            <section className="rounded-3xl border border-white/[0.09] bg-[#101510]/85 p-5 sm:p-6">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-lime-200">Seller information</p>
              <div className="mt-4 flex items-center gap-3">
                <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-lime-300/20 bg-lime-300/10 text-lg font-black text-lime-200">{sellerInitial}</div>
                <div className="min-w-0"><p className="truncate font-bold text-white">{sellerName}</p><p className="mt-1 text-xs text-white/40">MINX member</p></div>
              </div>
              <button type="button" onClick={() => void contactSeller()} disabled={contactLoading} className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/10 px-4 py-3 text-sm font-semibold text-white/75 transition hover:border-lime-300/30 hover:text-lime-200"><MessageCircle size={15} /> Contact seller</button>
            </section>

            <button type="button" onClick={() => { setReportOpen(true); setReportMessage(""); setReportSuccess(false); }} className="inline-flex items-center gap-2 px-2 py-1 text-xs font-semibold text-white/40 transition hover:text-red-200"><Flag size={14} /> Report this listing</button>
          </aside>
        </section>

        {reportOpen && (
          <div className="fixed inset-0 z-[10060] grid place-items-center overflow-y-auto bg-black/80 p-4 backdrop-blur-xl" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !reportLoading) setReportOpen(false); }}>
            <section role="dialog" aria-modal="true" aria-labelledby="listing-report-title" className="my-6 w-full max-w-lg rounded-3xl border border-white/10 bg-[#11160f] p-6 shadow-[0_35px_120px_rgba(0,0,0,0.7)] sm:p-8">
              <div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-bold uppercase tracking-[0.2em] text-lime-200">Help keep MINX safe</p><h2 id="listing-report-title" className="mt-2 text-2xl font-black">Report this listing</h2><p className="mt-2 text-sm leading-6 text-white/45">Tell our moderation team what looks wrong. Reports are private.</p></div><button type="button" onClick={() => setReportOpen(false)} disabled={reportLoading} aria-label="Close report dialog" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-white/10 text-white/65 hover:text-white disabled:opacity-40"><X size={18} /></button></div>
              {reportSuccess ? (
                <div className="mt-6 rounded-2xl border border-lime-300/20 bg-lime-300/[0.06] p-5"><div className="flex items-center gap-2 text-sm font-bold text-lime-200"><Check size={17} /> Report received</div><p className="mt-2 text-sm leading-6 text-white/65">{reportMessage}</p><button type="button" onClick={() => setReportOpen(false)} className="mt-5 rounded-xl bg-lime-300 px-4 py-2.5 text-sm font-bold text-black">Done</button></div>
              ) : (
                <form onSubmit={submitReport} className="mt-6 space-y-4">
                  <label className="block"><span className="mb-2 block text-xs font-bold text-white/65">Reason for report</span><select value={reportReason} onChange={(event) => setReportReason(event.target.value as ReportReason)} className="w-full rounded-xl border border-white/10 bg-[#090d08] px-4 py-3 text-sm text-white outline-none focus:border-lime-300/50">{REPORT_REASONS.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}</select></label>
                  <label className="block"><span className="mb-2 block text-xs font-bold text-white/65">Additional details <span className="font-normal text-white/30">(optional)</span></span><textarea value={reportDetails} onChange={(event) => setReportDetails(event.target.value)} maxLength={1000} rows={4} placeholder="Share any context that can help us review this listing…" className="w-full resize-y rounded-xl border border-white/10 bg-[#090d08] px-4 py-3 text-sm leading-6 text-white outline-none placeholder:text-white/25 focus:border-lime-300/50" /></label>
                  {reportMessage && <p role="alert" className="rounded-xl border border-red-300/20 bg-red-300/[0.05] p-3 text-xs leading-5 text-red-100">{reportMessage}</p>}
                  <button type="submit" disabled={reportLoading} className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-lime-300 px-4 py-3 text-sm font-black text-black transition hover:bg-lime-200 disabled:opacity-60">{reportLoading ? <LoaderCircle size={17} className="animate-spin" /> : <Flag size={16} />}{reportLoading ? "Submitting report…" : "Submit report"}</button>
                  <p className="text-center text-[10px] leading-5 text-white/30">You can submit one report per listing from your account.</p>
                </form>
              )}
            </section>
          </div>
        )}

        <footer className="mt-16 border-t border-white/[0.08] pt-5 text-center text-[10px] font-semibold tracking-[0.18em] text-white/25">MINX · DISCOVER · CONNECT · REHOME</footer>
      </div>
    </main>
  );
}
